# Event Seat Booking Service: Specification

Status: **Approved by the owner on 2026-12-15**, with decisions D1–D5 as recommended. Changes after that date are noted in the commit that makes them.
Sources: the employer's task (rules R1–R10, tests T1–T5, API §4; authoritative) and the owner's engineering brief (RabbitMQ and quality requirements). This file is the single source for names, states and rules. Other documents link here instead of repeating it.

## 1. Goal and scope

One venue event, 500 seats, many people wanting the same seats at once. Users hold 1–6 seats for 10 minutes, confirm them into a permanent booking, cancel, or wait for seats in a section. The system must stay correct under concurrency and worker crashes, and prove it.

In scope: NestJS API (2 instances), worker (2 processes), PostgreSQL, Redis, RabbitMQ, Nginx, one Next.js page in English and Arabic, migrations, seed, T1–T5, load script, DESIGN.md, README.

Out of scope: payments, email, real login, cloud deployment, multiple databases, Kubernetes, SSE/WebSockets.

Priority when time is short: R1, R5, R7, R8, R10 and T1–T5 first. Optional tooling is dropped before any of these.

## 2. Decisions that need the owner's approval

The owner approved all five recommendations on 2026-12-15. The rest of this spec assumes them.

| ID | Question | Recommendation | Why |
|---|---|---|---|
| D1 | Test runner: the brief says Jest | **Vitest 5.1.2** | NestJS 12 is ESM-only. In a trial on Node 24.21, Jest loaded it only with `--experimental-vm-modules`, which the brief discourages; Vitest needed no flag ([output](evidence/phase0-test-runner-trial.txt)). The tests use only functions Jest also has, so switching back means changing imports and rewriting `vitest.config.ts`. |
| D2 | Retry path: the brief proposes `holds.retry` and `waitlist.retry` queues | **RabbitMQ's built-in delayed retry** on quorum queues (4.3+) | RabbitMQ's documentation recommends it over a dead-letter retry loop, which can lose messages with default settings. Two fewer queues. |
| D3 | When an idempotency key meets the rate limit | **Requests answered from a stored record (the replay, or 422 for a different body) are not counted. A 429 is never stored.** | See §7.3. R8 and R9 cannot both be applied literally here. |
| D4 | Dedup: the brief lists a `processed_messages` table | **`outbox.completed_at`**, written in the same transaction as the business effect | One row shows "published but never processed", so lost work can be re-sent without a dedup record blocking it. |
| D5 | Prisma version | **Keep Prisma, pin 7.10.1** | npm's `latest` tag currently points to 8.0.0-rc.43, a release candidate with a different transaction API. |

## 3. Vocabulary and states

| Thing | States | Notes |
|---|---|---|
| Seat (`seats.state`) | `free`, `held`, `handoff`, `booked` | `handoff` means released, with people waiting in that section, and not yet offered. Internal only. |
| Hold (`holds.status`) | `active` → `confirmed` \| `expired` \| `cancelled` | All three end states are final. |
| Waitlist entry | `waiting` → `offered` \| `cancelled` | `offered` is final. If the offer lapses, the user may join again. |
| Offer | a hold whose `waitlist_entry_id` is set | Otherwise an ordinary hold. |
| Overdue hold | `status = 'active'` and `expires_at <= clock_timestamp()` | Logically expired; the worker has not processed it yet. |

## 4. How correctness is achieved

### 4.1 One lock, then the clock

Every transaction that changes seats, holds, bookings or the waitlist follows the same order:

1. If an `Idempotency-Key` was sent: `pg_advisory_xact_lock(hashtextextended(user || chr(31) || key, 0))`.
2. `SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE`.
3. `SELECT clock_timestamp()` as its **own statement**. This value, `T`, is the only "now" for the rest of the transaction.
4. Read, decide, write.

Isolation is READ COMMITTED, so statements after step 2 see everything committed by earlier lock holders. No HTTP, Redis or AMQP call happens inside a transaction.

Two rules keep this free of deadlocks. The relay, reconciler and clean-up never take the event lock, and they lock rows with `SKIP LOCKED` or change one row per transaction, so they never hold one row while waiting for another. A transaction uses exactly one pool connection; otherwise waiting requests could use up the pool and block the lock holder.

**Timeouts.** A process that freezes while holding the event lock would block every buyer. Application connections therefore set `idle_in_transaction_session_timeout = 5s`, `lock_timeout = 10s` and `statement_timeout = 15s`. An API request that times out, or waits more than 10 s for a pool connection, returns 503; a worker rejects the message for retry. These waits add up inside one request (10 s for a connection to look up a stored answer, 10 s for the transaction's connection, 10 s each for the idempotency-key lock and the event lock), so the API also ends any request at 15 s with the same 503, before the gateway's 20 s limit: a timeout at the gateway would count as a failure of the healthy instance and take it out of rotation for 5 s. Work that had already started goes on and may still commit; a repeated request with the same `Idempotency-Key` is safe.

`now()` and `CURRENT_TIMESTAMP` are **forbidden** in these transactions: they freeze at transaction start, so a confirm that waited for the lock could succeed after its deadline. The design probe reproduced this bug with `now()`.

Why one event lock: 500 seats, short transactions, and holds that can span sections. It gives one serial order that is easy to reason about. It is also the limit on writes at large scale (DESIGN.md).

### 4.2 The database refuses bad states on its own

Exact DDL: [docs/schema.sql](docs/schema.sql). The main guarantees:

| Rule | Enforced by |
|---|---|
| R1 | One row per seat with one `state` and a CHECK tying it to exactly one owner; `UNIQUE (event_id, seat_id)` on `booking_seats` as an independent second defence |
| R1 | A `held` seat must reference a hold that is `active` and lists that seat (foreign keys on `(hold_id, hold_status)` and on membership) |
| R2 | Partial unique index on `holds (event_id, user_id) WHERE status = 'active'` |
| R4 | `CHECK (expires_at = created_at + interval '10 minutes')` |
| R5 | `bookings.hold_id` is unique and can only reference a `confirmed` hold |
| R7 | `holds.waitlist_entry_id` is unique: one offer per entry, ever |

Not expressible as constraints, so enforced by the transaction and checked by [tests/invariants.sql](tests/invariants.sql): an active hold owns all its seats; every active hold has pending expiry work; every `handoff` seat has pending allocation work. FIFO order cannot be judged from the final state, so the deterministic waitlist tests prove it.

### 4.3 Operations

**Create hold.** If the user has an active hold that is not overdue: 409 `ACTIVE_HOLD_EXISTS`. If their hold is overdue, expire it here (same release routine as the worker) and continue. If any requested seat is not `free`: 409 with every unavailable seat and nothing held. Otherwise insert the hold, its seats, seat ownership and the expiry work item (`available_at = expires_at`). `ACTIVE_HOLD_EXISTS` is checked before `SEAT_UNAVAILABLE`.

**Confirm.** Unknown or someone else's hold: 404. A refusal never releases an overdue hold: the worker does that, so a 409 here changes nothing except a stored idempotency record. `expired`, or overdue at `T`: 409 `HOLD_EXPIRED`. `confirmed` or `cancelled`: 409 `HOLD_NOT_ACTIVE`. Otherwise, in one transaction: hold to `confirmed`, insert booking and its seats, seats to `booked`, expiry work completed. Confirm succeeds only if `T < expires_at`; at equality it has expired.

**Cancel.** Same ownership rule. Not active, or overdue: 409 `HOLD_NOT_ACTIVE` (the API defines no `HOLD_EXPIRED` for this endpoint), and an overdue hold is left for the worker to release, as with a refused confirm. Otherwise release.

**Expire (worker).** If `T < expires_at`, the message is early: reschedule it and do not mark it complete. If the hold is already final, complete without effect. Otherwise release.

**Release** (shared by cancel, expire and the overdue case above). For each section the hold covered: if anyone is `waiting` there, its seats become `handoff` and a `waitlist.allocate` item is written; if not, they become `free` at once. The hold becomes final and its expiry item is completed. All in one transaction.

**Allocate (worker), per section.** First, release every overdue hold that belongs to a user waiting in this section, with the same release routine; otherwise a person whose hold has ended but is not yet processed would lose their turn. Then walk `waiting` entries by `seq`, skipping users who have an active hold (R2). An entry fits if its count is no more than the section's `free` plus `handoff` seats. Give it the first run of adjacent seats in one row (lowest row, then lowest seat number), or else the lowest-numbered available seats. Create the 10-minute hold, mark the entry `offered`, continue with the remaining seats. Then every `handoff` seat left over becomes `free`. One transaction; a section has only 100 seats, so it is bounded.

**Recheck.** When a user's hold ends in any way, an allocation item is written for each section where that user is still waiting, so a skipped user is reconsidered. Release and Recheck can name the same section, so work is always inserted with `ON CONFLICT (work_key) DO NOTHING`.

### 4.4 Why the handoff gate exists

Without it: A cancels seat D-1-1 while W waits for it. Before the worker runs, stranger S requests D-1-1 and gets it. R7 says released seats go to the waitlist first. With the gate, S receives 409 because the seat is in `handoff`.

- **Scope:** only the released seats, only while that section has waiting entries. Other free seats stay on sale.
- **R6 still holds:** the cancelling user loses the seats immediately.
- **No lost wakeup:** every release commits its own work item with the gate. A later item that finds nothing to do completes harmlessly.
- **Cost:** if RabbitMQ is down, gated seats stay unavailable until it returns. We prefer that to breaking R7.

### 4.5 What users see while work is pending

| Real state | `GET /seats` | `GET /me` |
|---|---|---|
| `held` by the viewer, not overdue | `mine` | `activeHold` |
| `held` by the viewer, overdue | `held` | `activeHold: null` |
| `held` by someone else | `held` | – |
| `handoff` | `held` | – |
| `booked`, including the viewer's own | `booked` | listed in `bookings` |

A pending seat is therefore never shown as free.

## 5. Background work (R10)

PostgreSQL decides what must happen and when. RabbitMQ delivers it.

1. **Outbox.** Work is inserted in the same transaction as the change that causes it. `id` is the AMQP `messageId`. `work_key` is deterministic: `hold.expire:<holdId>` and `waitlist.allocate:<cause>:<section>`, where the cause is the hold that ended.
2. **Relay** (a loop in each worker, every 250 ms). A row is due when it is not published, not completed, `available_at` has passed, and its lease is empty or over. Claim up to 50 due rows with `FOR UPDATE SKIP LOCKED` and a 30 s lease in a short transaction; publish persistent and `mandatory` on a confirm channel; set `published_at` only after the confirm arrives and the message was not returned, and only if the row still carries this claim's `claimed_until` and is not completed. Only the relay publishes.
3. **Consumer.** One per queue in each worker, manual ack, prefetch 3 (so at most 6 of the worker's 8 connections; quorum queues do not support one shared limit). In one transaction: event lock, clock, lock the outbox row; if `completed_at` is set, stop; otherwise apply the effect and set `completed_at`. Ack **after** commit.
   - *Event or outbox row missing:* the work was finished and cleaned up, or its event is gone. Log a warning, change nothing, ack.
   - *Failure:* after the rollback, write `last_error` in a separate one-row update (best effort), then reject for retry.
4. **Reconciler** (a loop in each worker, every 5 s). Picks stuck items with `FOR UPDATE SKIP LOCKED`: not completed, and last published more than `60 s × 2^least(resend_count, 3)` ago plus up to 20% jitter. It clears `published_at` and `claimed_until`, sets `available_at` to now and adds 1 to `resend_count`; the relay then publishes the same `messageId` again. Nothing else changes `resend_count`. Work that keeps failing is re-sent without end, at most about every 8 to 10 minutes: giving up would lose it. Each round leaves one copy in the DLQ and an error in the log.
5. **Repair** (same loop, under the event lock; should never find anything, and logs an error if it does). An overdue hold without pending work: reopen or insert its `hold.expire` row. `handoff` seats without pending work: insert `waitlist.allocate:repair-<uuid>:<section>`.
6. **Clean-up** (hourly). Delete expired idempotency records and outbox rows completed more than 24 hours ago, in batches.

An early message is rescheduled by setting `available_at = expires_at`, `published_at = NULL` and `claimed_until = NULL`, and acked after that commit. The AMQP heartbeat is 15 s, so a frozen worker's messages return to the queue.

**Topology.** Direct exchange `booking.commands.v1`; durable quorum queues `holds.expire` and `waitlist.allocate`, whose routing keys are the message types `hold.expire` and `waitlist.allocate`; fanout dead-letter exchange `booking.dlx` bound to the durable quorum queue `booking.dlq` (fanout, so no routing key can miss it). Arguments of both work queues: `x-queue-type: quorum`, `x-dead-letter-exchange: booking.dlx`, `x-delayed-retry-type: failed`, `x-delayed-retry-min: 2000`, `x-delayed-retry-max: 10000`, `x-delivery-limit: 5`. Retry delays grow by 2 s each time: 2, 4, 6, 8 and 10 s, about 30 s of waiting, which normally ends before the reconciler's first re-send at 60 s. Slow attempts can make the two overlap; that is harmless, because `completed_at` stops duplicates. Topology and consumers are created in amqplib's recovery `setup` function, because recovery does not recreate them by itself.

**Failures must use `basic.reject(requeue = true)`, never `basic.nack`.** Since RabbitMQ 4.3, `nack` with requeue does not count towards the delivery limit, so a poison message would loop forever.

**Envelope.** `messageId`, `type`, `schemaVersion` (1), `correlationId`, `eventId`, `payload` (`{holdId}` or `{section}`), `createdAt`. No user names. Unknown types or versions go to the DLQ.

Delivery is at-least-once. Effects happen exactly once because `completed_at` commits together with the effect. We do not claim exactly-once delivery. Failure windows: [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md).

## 6. HTTP API

Paths, success shapes and codes are exactly those in the employer's §4. Additions are marked **+**.

| Endpoint | Success | Errors |
|---|---|---|
| `GET /events/:eventId` | 200 | 404 `EVENT_NOT_FOUND` + |
| `GET /events/:eventId/seats` | 200, 500 items ordered by section, row, number | 404 `EVENT_NOT_FOUND` + |
| `POST /events/:eventId/holds` | 201 `{holdId, seatIds, status, expiresAt}` | 400 `INVALID_REQUEST`; 404 + `EVENT_NOT_FOUND`; 409 `SEAT_UNAVAILABLE`, `ACTIVE_HOLD_EXISTS`; 422 `IDEMPOTENCY_KEY_REUSED`; 429 `RATE_LIMITED`; 503 + `SERVICE_UNAVAILABLE` |
| `POST /holds/:holdId/confirm` | 200 `{bookingId, seatIds}` | 404 `HOLD_NOT_FOUND`; 409 `HOLD_EXPIRED`, `HOLD_NOT_ACTIVE`; 422 `IDEMPOTENCY_KEY_REUSED` |
| `DELETE /holds/:holdId` | 204, empty | 404 `HOLD_NOT_FOUND`; 409 `HOLD_NOT_ACTIVE` |
| `POST /events/:eventId/waitlist` | 201 `{entryId, section, count, status, position}` | 400; 404 + `EVENT_NOT_FOUND`; 409 `ALREADY_ON_WAITLIST` |
| `DELETE /waitlist/:entryId` | 204, empty | 404 + `WAITLIST_ENTRY_NOT_FOUND` |
| `GET /me` | 200 `{activeHold, bookings, waitlist}` | – |
| `GET /health` | 200 `{status, database, redis}` | – |

Rules:

- **Any endpoint** can also return 400 `INVALID_REQUEST` for a bad `X-User-Id` (except `/health`), and 503 + `SERVICE_UNAVAILABLE` when the database is unreachable or a timeout in §4.1 is hit. Endpoints that take an `Idempotency-Key` return 400 for a malformed one. An unknown path is 404 `INVALID_REQUEST`.
- **Errors** are always `{"error": {"code", "message"}}`. `SEAT_UNAVAILABLE` adds the list as `error.unavailable` and as top-level `unavailable`, because the employer's text does not say which. Unexpected failures return 500 `INTERNAL_ERROR` with no details. A body over 16 KB returns 413 + `PAYLOAD_TOO_LARGE`; Nginx answers its own 413 in the same shape for a body over 64 KB, before the request reaches the API. A body whose content type is not `application/json`, or that is not valid JSON, returns 400 `INVALID_REQUEST` (no 415) and is never stored under an idempotency key. The content type is checked first, so a non-JSON body between 16 and 64 KB gets 400, not 413. Nginx also answers a path it cannot parse (`%00`, `%ZZ`) in this shape, as 400. It answers `/gateway-health` itself (the container's health check, no instance involved), and its internal error location is not reachable from outside (a JSON 404). Nginx returns its own 502, 503 and 504 errors in the same JSON shape, as 503 `SERVICE_UNAVAILABLE`. A method the API does not use (`TRACE` and any unknown one) is answered by Nginx as 405 `INVALID_REQUEST`, a transfer coding Nginx does not implement as 501 `INVALID_REQUEST`, and an HTTP version above 1 as 505 `INVALID_REQUEST`, all in the same shape. Nginx's own 500 is the same shape with `INTERNAL_ERROR`. A request that Node's HTTP parser refuses before any route (headers over its limit, a control character in a header value) is answered by the API as 400 `INVALID_REQUEST`. So no HTML page and no empty body from Node reaches a client. A failed request (5xx) is written to the log once, in the request's own line with its status and the class and code of the error, never its message.
- **Identity.** Every request needs `X-User-Id`; missing, blank or over 50 characters is 400. The header's bytes are decoded as strict UTF-8; if they are not valid UTF-8 they are kept as latin1. Replacement characters are never used, since they would turn `José` and `Josè` into one user. Browsers refuse to send a raw Arabic name in a header, so the web client sends its UTF-8 bytes; `curl` already does. Length is counted in characters, not bytes. `/health` answers without the header, so container health checks cannot fail on it; so does the API documentation page at `/docs` +, because a browser cannot add a header when opening a page. This identifies, it does not authenticate.
- **Ids.** The seeded event id is `summer-concert-2027`. A malformed UUID in a path is treated as not found (404), not 400.
- **`seatIds`** in responses are sorted by section, row, number.
- **`GET /me`** has no event id, so it covers all events. It is one SQL statement with one clock reading, so the three parts agree with each other. R2 allows one active hold per event; with more than one, `activeHold` is the newest by creation time, and it also carries `fromWaitlist`. `bookings` are ordered by confirmation time, `waitlist` by joining order. `bookings` items are `{bookingId, seatIds, confirmedAt}`; `waitlist` lists `waiting` entries, and `offered` ones while their offer is still active (with `position: null`), so a client can see the change. `position` is the entry's 1-based place among `waiting` entries in its section, including users who are temporarily ineligible.
- **`DELETE /waitlist/:entryId`**: own `waiting` entry is cancelled; own entry already `cancelled` or `offered` returns 204 and changes nothing (the offer is a hold, cancelled through `DELETE /holds`); unknown or someone else's returns 404.
- **`/health`** always returns 200 while the process runs; `status` is `ok` or `degraded`, and each dependency is `up` or `down`.
- **Headers +**: `X-Instance-Id` (proves both instances serve traffic), `X-Request-Id`, `Cache-Control: no-store`.
- Unknown body fields are ignored.

## 7. Idempotency and rate limit

### 7.1 Idempotency (R9)

- Key: 1–255 printable ASCII characters, else 400. Unique per `(user, key)` across both operations.
- Fingerprint: SHA-256 of operation, target id and canonical body. `seatIds` are sorted first, so the same seats in another order are the same request.
- The record is written in the same transaction as the outcome, so there is no half-finished marker to recover. Parallel equal keys queue on the advisory lock.
- **Stored:** every outcome of a request that passed the limiter: 200, 201, 400, 404, 409. **Not stored:** 422 (the first record stays), 429 and 5xx, and requests rejected before they can be identified (missing user, bad key, unparseable JSON).
- The body is stored as text and replayed exactly. A replay returns the original answer even if the hold has since ended.
- The fingerprint of a confirm uses the hold id in lowercase, so the same id in upper case is the same request.
- Idempotency reads the clock on its own, not from the event lock. The look-up of a stored record uses `clock_timestamp()` inside its statement to decide whether the record is still alive, before the transaction and again under the key lock. The `created_at` of a new record (and so its 24 hours) is a separate reading taken right after the key lock, before the event lock, because a 400 or 404 may be answered without taking the event lock. It is not the transaction's `T` (§4.1); it only decides how long a record lives.
- Valid for 24 hours by database time; an expired record is treated as absent and overwritten.

### 7.2 Rate limit (R8)

- Redis sorted set per user, one atomic Lua script, Redis server time in whole milliseconds as the score, 60-second sliding window, limit 10, key expiry 60 s. The member is derived from the `Idempotency-Key`, or is a new UUID when there is none. If the member is already in the window, the request passes without using another slot, so parallel copies of one request count once and cannot split into 201 and 429.
- Only accepted requests use a slot, so rejected retries do not extend the wait. `Retry-After` is the whole seconds until the oldest slot frees, rounded up, at least 1.
- Every `POST /holds` that reaches the limiter counts, including ones that then fail with 400 or 409.
- Redis unavailable: new holds get 503 (no local fallback). Replays, confirm, cancel and reads still work.

### 7.3 Order of checks on `POST /holds`, and the R8/R9 conflict (D3)

1. Identity and key format → 400
2. If a key was sent and a live record exists: same fingerprint → **replay**; different → **422**
3. Rate limit → 429
4. Transaction (§4.1): key lock, the key check again, body validation → 400, then the event lock and the operation

R8 says every hold request counts. R9 says a replay returns the first response and changes nothing. If replays were limited, a promised replay could become 429. So replays are free, and so is the 422 that protects the stored record. If a 429 were stored, retrying with the same key after `Retry-After` would return 429 for 24 hours, so it is not stored: that request never started.

Accepted consequence: a client can send unlimited replays or 422s. Each is one primary-key read and cannot touch a seat.

## 8. Web page

One responsive Next.js page at `http://localhost:3000`. The browser calls same-origin `/api/*`, which Next.js rewrites to Nginx, so no CORS is needed. Next.js fixes the rewrite target during `next build`, so it is a Docker build argument (default `http://gateway:8080`), not a runtime variable.

- **Name** in local storage. Changing it clears the selection and all user data, and discards answers still in flight for the old name.
- **Event** start in the viewer's timezone with the event's in brackets, e.g. `Sun 20 June, 21:00 (Asia/Amman 20:00)`.
- **Seat map:** 500 buttons in sections, rows and seats. Free, held, booked, mine and selected differ by label or icon as well as colour. At most 6 selected; each can be taken out on its own. A wide screen shows all five sections; a phone shows one at a time, chosen on a small plan of the venue. Nothing scrolls sideways. The look is described in [docs/UI_DESIGN.md](docs/UI_DESIGN.md).
- **Live updates:** poll `/seats` and `/me` every second; never overlap requests; pause when the tab is hidden and refresh on return; show "offline" after failures. Chosen over SSE because it needs no shared connection state across two instances. Budget: 250 ms relay + worker + 1 s poll, under the required 2 s.
- **Hold:** live countdown, Confirm, Cancel. One new idempotency key per user action, reused only when retrying that same action after a network failure.
- **Waitlist:** join, position, cancel, and a clear notice with its own countdown when an offer arrives. The panel is one line until a section is full or the user is on a list; then it opens by itself.
- **Bookings:** a list of the user's confirmed seats from `GET /me`, with an empty state.
- **Errors:** a translated message for every code in §6, with a live countdown after 429.
- **Languages:** English and Arabic. Arabic sets `lang="ar" dir="rtl"` on the whole page; seat ids stay left-to-right.

## 9. Setup and topology

`docker compose up` from a fresh clone starts everything, with no `.env` needed.

| Service | Image | Host port |
|---|---|---|
| `postgres` | `postgres:18.7-alpine3.24` | 127.0.0.1:15432 |
| `redis` | `redis:8.6.10-alpine3.23` | 127.0.0.1:16379 |
| `rabbitmq` | `rabbitmq:4.3.9-alpine` | 127.0.0.1:15673 |
| `migrate` (one-shot: migrations, then seed) | app image | – |
| `api-1`, `api-2` | app image | – |
| `worker-1`, `worker-2` | app image | – |
| `gateway` | `nginx:1.30.9-alpine3.24` | 8080 |
| `web` | its own image (`infrastructure/docker/web.Dockerfile`) | 3000 |

- Both images (the app image for API, worker and migrate; the `web` image) use `node:24.24.0-alpine3.24`, multi-stage, non-root, frozen lockfile.
- Database, Redis and broker ports are bound to 127.0.0.1 only, so the tests can run on the host. The numbers avoid local installs and the range systems use for outgoing connections, and can be overridden by environment variables.
- PostgreSQL 18 images keep data under `/var/lib/postgresql`, not `/var/lib/postgresql/data`: the volume must mount there.
- **Host prerequisites:** Docker Compose to run the app; Node 24 as well for the tests and load script. Commands: `npx pnpm@12.29.0 install --frozen-lockfile`, then `npm test` and `npm run load`.
- The load script creates its own 500-seat event, so it can be repeated and never fills the Summer Concert. `npm run load -- --event <id>` targets another event.
- The migration stops if the database encoding is not UTF-8.
- Nginx must not retry `POST` on another instance.
- The seed is safe to repeat and never resets seats. Start time is computed by PostgreSQL from `2027-06-20 20:00` and `Asia/Amman` (verified: 17:00 UTC).
- Database pools: API 10 each, workers 8 each.

Pinned libraries (checked against npm on 2026-12-15): TypeScript 6.0.3 (7.x is outside the range `@nestjs/swagger` and `typescript-eslint` accept), NestJS 12.7.0, `@nestjs/swagger` 12.1.3, Prisma and `@prisma/adapter-pg` 7.10.1, `pg` 8.23.1, `amqplib` 2.4.4 (includes types and reconnection), `ioredis` 6.2.0, Next.js 16.5.1, React 19.3.1, `nestjs-pino` 5.3.2, Vitest 5.1.2, Playwright 1.66.0, ESLint 10.17.0, Prettier 3.10.3. Node 24, pnpm 12.

## 10. Acceptance

| Check | Must show |
|---|---|
| T1 | 200 users, one seat, both instances: exactly one 201, 199 × 409 |
| T2 | 50 confirm/expiry races through the real worker: each ends booked or released, never both or neither |
| T3 | A worker killed mid-allocation: no seat offered twice, no entry offered twice, work completes after restart |
| T4 | 15 requests from one user, both instances: exactly 10 pass the limiter, 5 × 429 with `Retry-After` |
| T5 | Same key twice, and in parallel: one hold, identical status and body |
| Invariants | `tests/invariants.sql` returns zero rows after the integration tests that change seats and after every load run |
| Load | 1,000 users within a minute; report printed from real traffic and SQL; zero double bookings |
| Setup | Fresh clone, one command, 500 free seats; restart keeps data |

"Accepted" in T4 means *passed the limiter* (any status except 429). By R2, only one of the ten can be 201 unless the user cancels in between; the test cancels, so all ten are 201.

Targets to measure, not promises: p95 under 250 ms in normal use and under 500 ms during the load test.

## 11. Assumptions and known limits

- Waitlist allocation is triggered by a release (R7) or when a skipped user becomes eligible. Joining while enough seats are already free does not create an offer: those seats can simply be held.
- A waiting user who already has an active hold is passed over, because R2 allows one hold per user. The entry keeps its place and is reconsidered when that hold ends; meanwhile a later entry can get the seats.
- With a key, a 400 is stored like any other first response, so reusing that key with a corrected body returns 422.
- If an offer lapses, its entry stays `offered` and is not re-queued.
- A booking does not count as an active hold, so a user can book more than once.
- During a RabbitMQ outage holds, confirms and cancels work and late confirms are still refused, but expired seats stay `held` until it returns.
- The page is sent with `frame-ancestors 'none'`, `nosniff` and `Referrer-Policy: same-origin`, so no other page can put it in a frame. There is no full script policy (`script-src`): Next.js writes inline scripts into every page, and allowing them needs a nonce per request, which makes every page dynamic. The page has no user-written HTML, so this was left out on purpose.
- `X-User-Id` can be impersonated by design. Production would need real authentication. A latin1 client sending `Ã©` and a UTF-8 client sending `é` send the same bytes, so they are the same user.
- Workers are not restarted automatically after a crash (T3 must control when they return). The other worker carries on; `docker compose up -d` brings the dead one back.
- Two API and two worker processes give process redundancy. PostgreSQL, Redis, RabbitMQ and Nginx remain single points of failure locally.

## 12. Approaches considered

| Approach | Verdict |
|---|---|
| **Event-row lock + constraints** | Chosen. One serial order; simple to prove and explain; throughput bounded by one lock. |
| Seat-row locks in sorted order | Better throughput across sections, but R2, the waitlist and cross-section holds each need extra locks and ordering rules. The path for a much larger event. |
| SERIALIZABLE with retries | Correct, but hundreds of users on one seat cause a storm of retries. |
| Redis lock or Redis as seat owner | Rejected. A lost or expired lock could double-book, and seats and bookings would live in two stores. |
| Separate booking, hold and waitlist services | Rejected. They change together in one transaction. |
