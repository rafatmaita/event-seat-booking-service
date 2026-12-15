# Event Seat Booking Service: Specification

Status: **Phase 0 draft, awaiting owner approval.** No application code exists yet.
Sources: the employer's task (rules R1–R10, tests T1–T5, API §4; authoritative) and the owner's engineering brief (RabbitMQ and quality requirements). This file is the single source for names, states and rules. Other documents link here instead of repeating it.

## 1. Goal and scope

One venue event, 500 seats, many people wanting the same seats at once. Users hold 1–6 seats for 10 minutes, confirm them into a permanent booking, cancel, or wait for seats in a section. The system must stay correct under concurrency and worker crashes, and prove it.

In scope: NestJS API (2 instances), worker (2 processes), PostgreSQL, Redis, RabbitMQ, Nginx, one Next.js page in English and Arabic, migrations, seed, T1–T5, load script, DESIGN.md, README.

Out of scope: payments, email, real login, cloud deployment, multiple databases, Kubernetes, SSE/WebSockets.

Priority when time is short: R1, R5, R7, R8, R10 and T1–T5 first. Optional tooling is dropped before any of these.

## 2. Decisions that need the owner's approval

Each has a recommendation that the rest of this spec assumes.

| ID | Question | Recommendation | Why |
|---|---|---|---|
| D1 | Test runner: the brief says Jest | **Vitest 5.1.2** | NestJS 12 is ESM-only. Tested: plain Jest fails to load it; Jest works only with `--experimental-vm-modules`, which the brief discourages. Vitest passed with no flags. Tests use only `describe/it/expect`, so switching back is cheap. |
| D2 | Retry path: the brief proposes `holds.retry` and `waitlist.retry` queues | **RabbitMQ's built-in delayed retry** on quorum queues (4.3+) | RabbitMQ's documentation recommends it over a dead-letter retry loop, which can lose messages with default settings. Two fewer queues. |
| D3 | When an idempotent replay meets the rate limit | **A replay is answered from its record and costs nothing. A 429 is never stored.** | See §7.3. R8 and R9 cannot both be applied literally here. |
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

Isolation is READ COMMITTED, so statements after step 2 see everything committed by earlier lock holders. No HTTP, Redis or AMQP call happens inside a transaction. The relay locks only `outbox` rows and never takes the event lock, so no lock cycle exists.

`now()` and `CURRENT_TIMESTAMP` are **forbidden** in these transactions: they freeze at transaction start, so a confirm that waited for the lock could succeed after its deadline. The design probe reproduced this bug with `now()`.

Why one event lock: 500 seats, short transactions, and holds that can span sections. It gives one serial order that is easy to reason about. It is also the first bottleneck at large scale (DESIGN.md).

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

Not expressible as constraints, so enforced by the transaction and checked by [tests/invariants.sql](tests/invariants.sql): an active hold owns all its seats; every active hold has pending expiry work; every `handoff` seat has pending allocation work; FIFO order.

### 4.3 Operations

**Create hold.** If the user has an active hold that is not overdue: 409 `ACTIVE_HOLD_EXISTS`. If their hold is overdue, expire it here (same release routine as the worker) and continue. If any requested seat is not `free`: 409 with every unavailable seat and nothing held. Otherwise insert the hold, its seats, seat ownership and the expiry work item (`available_at = expires_at`). `ACTIVE_HOLD_EXISTS` is checked before `SEAT_UNAVAILABLE`.

**Confirm.** Unknown or someone else's hold: 404. `expired`, or overdue at `T`: 409 `HOLD_EXPIRED`. `confirmed` or `cancelled`: 409 `HOLD_NOT_ACTIVE`. Otherwise, in one transaction: hold to `confirmed`, insert booking and its seats, seats to `booked`, expiry work completed. Confirm succeeds only if `T < expires_at`; at equality it has expired.

**Cancel.** Same ownership rule. Not active, or overdue: 409 `HOLD_NOT_ACTIVE` (the API defines no `HOLD_EXPIRED` for this endpoint). Otherwise release.

**Expire (worker).** If `T < expires_at`, the message is early: reschedule it and do not mark it complete. If the hold is already final, complete without effect. Otherwise release.

**Release** (shared by cancel, expire and the overdue case above). For each section the hold covered: if anyone is `waiting` there, its seats become `handoff` and a `waitlist.allocate` item is written; if not, they become `free` at once. The hold becomes final and its expiry item is completed. All in one transaction.

**Allocate (worker), per section.** Walk `waiting` entries by `seq`, skipping users who already have an active hold (R2). An entry fits if its count is no more than the section's `free` plus `handoff` seats. Give it the first run of adjacent seats in one row (lowest row, then lowest seat number), or else the lowest-numbered available seats. Create the 10-minute hold, mark the entry `offered`, continue with the remaining seats. Then every `handoff` seat left over becomes `free`. One transaction; a section has only 100 seats, so it is bounded.

**Recheck.** When a user's hold ends in any way, an allocation item is written for each section where that user is still waiting, so a skipped user is reconsidered.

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

1. **Outbox.** Work is inserted in the same transaction as the change that causes it. `id` is the AMQP `messageId`. `work_key` is deterministic: `hold.expire:<holdId>` and `waitlist.allocate:<causeHoldId>:<section>`.
2. **Relay** (a loop in each worker, every 250 ms). Claim up to 50 due rows with `FOR UPDATE SKIP LOCKED` and a 30 s lease in a short transaction; publish persistent and `mandatory` on a confirm channel; set `published_at` only after the confirm arrives and the message was not returned.
3. **Consumer.** Manual ack, prefetch 5. In one transaction: event lock, clock, lock the outbox row; if `completed_at` is set, stop; otherwise apply the effect and set `completed_at`. Ack **after** commit.
4. **Reconciler** (a loop in each worker, every 5 s). Items published but not completed for longer than 30 s × 2^attempts (with jitter, capped at 5 min) are re-sent with the same `messageId`. It also recreates missing work for overdue holds and `handoff` seats, as a safety net.

**Topology.** Direct exchange `booking.commands.v1`; durable quorum queues `holds.expire` and `waitlist.allocate`, whose routing keys are the message types `hold.expire` and `waitlist.allocate`; dead-letter exchange `booking.dlx` to queue `booking.dlq`. Queue arguments: `x-delayed-retry-type: failed`, `x-delayed-retry-min: 1000`, `x-delayed-retry-max: 30000`, `x-delivery-limit: 5`.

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

- **Errors** are always `{"error": {"code", "message"}}`. `SEAT_UNAVAILABLE` adds `error.unavailable: string[]`. Unexpected failures return 500 `INTERNAL_ERROR` with no details.
- **Identity.** Every request needs `X-User-Id`; missing, blank or over 50 characters is 400. The header is read as UTF-8 bytes (Node exposes it as latin1). Browsers refuse to send a raw Arabic name in a header, so the web client sends its UTF-8 bytes; `curl` already does. Length is counted in characters, not bytes. This identifies, it does not authenticate.
- **Ids.** The seeded event id is `summer-concert-2027`. A malformed UUID in a path is treated as not found (404), not 400.
- **`seatIds`** in responses are sorted by section, row, number.
- **`GET /me`**: `bookings` items are `{bookingId, seatIds, confirmedAt}`; `waitlist` lists only `waiting` entries. `position` is the entry's 1-based place among `waiting` entries in its section, including users who are temporarily ineligible.
- **`DELETE /waitlist/:entryId`**: own `waiting` entry is cancelled; own entry already `cancelled` or `offered` returns 204 and changes nothing (the offer is a hold, cancelled through `DELETE /holds`); unknown or someone else's returns 404.
- **`/health`** always returns 200 while the process runs; `status` is `ok` or `degraded`, and each dependency is `up` or `down`.
- **Headers +**: `X-Instance-Id` (proves both instances serve traffic), `X-Request-Id`, `Cache-Control: no-store`.
- Request body limit 16 KB. Unknown body fields are ignored.

## 7. Idempotency and rate limit

### 7.1 Idempotency (R9)

- Key: 1–255 printable ASCII characters, else 400. Unique per `(user, key)` across both operations.
- Fingerprint: SHA-256 of operation, target id and canonical body. `seatIds` are sorted first, so the same seats in another order are the same request.
- The record is written in the same transaction as the outcome, so there is no half-finished marker to recover. Parallel equal keys queue on the advisory lock.
- **Stored:** every outcome decided inside the transaction: 200, 201, 404 and 409. **Not stored:** 400, 422, 429, 5xx, which are decided before any work starts or have no known outcome.
- The body is stored as text and replayed exactly. A replay returns the original answer even if the hold has since ended.
- Valid for 24 hours by database time; an expired record is treated as absent and overwritten.

### 7.2 Rate limit (R8)

- Redis sorted set per user, one atomic Lua script, Redis server time, 60-second sliding window, limit 10, key expiry 60 s.
- Only accepted requests use a slot, so rejected retries do not extend the wait. `Retry-After` is the whole seconds until the oldest slot frees, rounded up, at least 1.
- Every `POST /holds` that reaches the limiter counts, including ones that then fail with 400 or 409.
- Redis unavailable: new holds get 503 (no local fallback). Replays, confirm, cancel and reads still work.

### 7.3 Order of checks on `POST /holds`, and the R8/R9 conflict (D3)

1. Identity and key format → 400
2. If a key was sent and a live record exists: same fingerprint → **replay**; different → **422**
3. Rate limit → 429. If a key was sent, take the key lock and look once more before answering 429, in case an identical request has just committed.
4. Body validation → 400
5. Transaction (§4.1), which repeats the key check under the lock

R8 says every hold request counts. R9 says a replay returns the first response and changes nothing. If replays were limited, a promised replay could become 429. So replays are free. If a 429 were stored, retrying with the same key after `Retry-After` would return 429 for 24 hours, so it is not stored: that request never started.

Accepted consequence: a client can send unlimited replays. Each is one primary-key read and cannot touch a seat.

## 8. Web page

One responsive Next.js page at `http://localhost:3000`. The browser calls same-origin `/api/*`, which Next.js rewrites to Nginx, so no CORS is needed.

- **Name** in local storage. Changing it clears the selection and all user data, and discards answers still in flight for the old name.
- **Event** start in the viewer's timezone with the event's in brackets, e.g. `Sun 20 June, 21:00 (Asia/Amman 20:00)`.
- **Seat map:** 500 buttons in sections, rows and seats. Free, held, booked, mine and selected differ by label or icon as well as colour. At most 6 selected.
- **Live updates:** poll `/seats` and `/me` every second; never overlap requests; pause when the tab is hidden and refresh on return; show "offline" after failures. Chosen over SSE because it needs no shared connection state across two instances. Budget: 250 ms relay + worker + 1 s poll, under the required 2 s.
- **Hold:** live countdown, Confirm, Cancel. One new idempotency key per user action, reused only when retrying that same action after a network failure.
- **Waitlist:** join, position, cancel, and a clear notice with its own countdown when an offer arrives.
- **Errors:** a translated message for every code in §6, with a live countdown after 429.
- **Languages:** English and Arabic. Arabic sets `lang="ar" dir="rtl"` on the whole page; seat ids stay left-to-right.

## 9. Setup and topology

`docker compose up` from a fresh clone starts everything, with no `.env` needed.

| Service | Image | Host port |
|---|---|---|
| `postgres` | `postgres:18.7-alpine3.24` | 127.0.0.1:55432 |
| `redis` | `redis:8.6.10-alpine3.23` | 127.0.0.1:56379 |
| `rabbitmq` | `rabbitmq:4.3.9-alpine` | 127.0.0.1:55672 |
| `migrate` (one-shot: migrations, then seed) | app image | – |
| `api-1`, `api-2` | app image | – |
| `worker-1`, `worker-2` | app image | – |
| `gateway` | `nginx:1.30.9-alpine3.24` | 8080 |
| `web` | app image | 3000 |

- App images use `node:24.24.0-alpine3.24`, multi-stage, non-root, frozen lockfile.
- Database, Redis and broker ports are bound to 127.0.0.1 only, so the tests can run on the host. Unusual numbers avoid clashes with local installs.
- PostgreSQL 18 images keep data under `/var/lib/postgresql`, not `/var/lib/postgresql/data`: the volume must mount there.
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
| Invariants | `tests/invariants.sql` returns zero rows after every test and load run |
| Load | 1,000 users within a minute; report printed from real traffic and SQL; zero double bookings |
| Setup | Fresh clone, one command, 500 free seats; restart keeps data |

"Accepted" in T4 means *passed the limiter* (any status except 429). By R2, only one of the ten can be 201 unless the user cancels in between; the test cancels, so all ten are 201.

Targets to measure, not promises: p95 under 250 ms in normal use and under 500 ms during the load test.

## 11. Assumptions and known limits

- Waitlist allocation is triggered by a release (R7) or when a skipped user becomes eligible. Joining while enough seats are already free does not create an offer: those seats can simply be held.
- If an offer lapses, its entry stays `offered` and is not re-queued.
- A booking does not count as an active hold, so a user can book more than once.
- During a RabbitMQ outage holds, confirms and cancels work and late confirms are still refused, but expired seats stay `held` until it returns.
- `X-User-Id` can be impersonated by design. Production would need real authentication.
- Two API and two worker processes give process redundancy. PostgreSQL, Redis, RabbitMQ and Nginx remain single points of failure locally.

## 12. Approaches considered

| Approach | Verdict |
|---|---|
| **Event-row lock + constraints** | Chosen. One serial order; simple to prove and explain; throughput bounded by one lock. |
| Seat-row locks in sorted order | Better throughput across sections, but R2, the waitlist and cross-section holds each need extra locks and ordering rules. The path for a much larger event. |
| SERIALIZABLE with retries | Correct, but hundreds of users on one seat cause a storm of retries. |
| Redis lock or Redis as seat owner | Rejected. A lost or expired lock could double-book, and seats and bookings would live in two stores. |
| Separate booking, hold and waitlist services | Rejected. They change together in one transaction. |
