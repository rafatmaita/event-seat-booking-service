# Testing strategy

The acceptance table is [SPEC §10](../SPEC.md#10-acceptance). This file says how the tests that already exist work, why they can be trusted, what the Phase 0 self-check showed, and what is still missing. Nothing has been run against the real application: it does not exist yet. Every command below is planned.

## 1. Levels

| Level | Where | Needs | Count today | Purpose |
|---|---|---|---|---|
| Unit | [tests/unit](../tests/unit) | Nothing running | 12 tests in 2 files | Pure rules: seat allocation order, request fingerprint, user-id decoding |
| Integration | [tests/integration](../tests/integration) | The whole stack from `docker compose up`, plus direct access to PostgreSQL and RabbitMQ | 68 tests in 8 files | Real HTTP through the gateway, real database, real workers. T1 to T5 live here |
| Invariants | [tests/invariants.sql](../tests/invariants.sql) | A database | Run after tests | Every returned row is a violation; zero rows expected |
| End-to-end browser | [tests/e2e](../tests/e2e) | Playwright 1.66.0 (Chromium) against the page at :3000 | 6 (H01) | Page behaviour, Arabic layout, freshness |
| Load | Not written | The stack | 0 | 1,000 users; see [docs/PERFORMANCE_STRATEGY.md](PERFORMANCE_STRATEGY.md) |

The runner is Vitest (D1). [vitest.config.ts](../vitest.config.ts) has two projects, `unit` and `integration`. The integration project turns file parallelism off, because T3 kills and restarts the shared workers and no other file may run meanwhile. Vitest's documentation lists `fileParallelism` as a per-project setting (checked 2026-12-15).

## 2. How T1 to T5 work, and why they are trustworthy

Common to all: users and events are created for the test, assertions are made on both the HTTP answer and the database, and the database result is checked with the invariants file.

**T1** ([t1-same-seat.test.ts](../tests/integration/t1-same-seat.test.ts)). 200 distinct users send a hold for `B-4-7` in one `Promise.all` through the gateway. Asserts one 201, 199 × 409 each with `SEAT_UNAVAILABLE` and the seat listed, and that **two different `X-Instance-Id` values** answered, so the race crossed processes. Then asserts in SQL: exactly one hold, exactly one non-free seat, no booking. Limit: `Promise.all` starts the requests in one tick but is not a true start barrier.

**T2** ([t2-confirm-vs-expiry.test.ts](../tests/integration/t2-confirm-vs-expiry.test.ts)). Three tests:
- *50 races.* Each run takes a fresh hold, moves its deadline to about 120 ms ahead using the database clock (`expireIn` shifts `created_at` too, so the hold still lasts 10 minutes and no production value changes), waits 90 to 150 ms, then confirms. The worker is not told anything; it picks up its own expiry. Each run must end as booked (booking, `booked` seat) or as `expired` with a `free` seat and `HOLD_EXPIRED`.
- *Late confirm behind the lock.* The test locks the event row, queues a confirm before the deadline, waits until the confirm is waiting for the lock, lets the deadline pass, then releases. The confirm must fail. This is the test that catches `now()`.
- *Early confirm.* Confirm 1.5 s before the deadline wins, and the later expiry changes nothing.

**T3** ([t3-worker-crash.test.ts](../tests/integration/t3-worker-crash.test.ts)). Two tests:
- *Real crash.* Section E is filled except two seats. One user holds them, two others wait. The test kills both workers with SIGKILL (`docker compose kill -s SIGKILL`), cancels the hold (the API still works), locks one released seat row from the test, starts the workers, and waits until a worker has inserted the offer hold and is blocked updating that seat. Then it kills the workers again and releases the lock. No code in the worker is changed for the test. It then checks nothing from the dead transaction survived and the work is still owed, restarts the workers, and checks the first waiter has the offer and the second still waits at position 1.
- *Duplicate delivery.* After a normal allocation the test publishes ten copies of the same message straight to the exchange and checks that offers and `completed_at` do not change, that `booking.dlq` did not grow and that `last_error` is unchanged. This **simulates** a crash between commit and ack; no process is killed in that window.

**T4** ([t4-rate-limit.test.ts](../tests/integration/t4-rate-limit.test.ts)). Fifteen holds from one user. Each successful hold is cancelled so R2 does not hide the limiter. A third request (`GET /me`) per round changes the proxy's alternation, so holds reach both instances; the test asserts that. Expects 10 × 201 then 5 × 429 with a `Retry-After` between 1 and 60. A second test sends 15 at once and expects exactly 5 × 429 among them (one 201, nine `ACTIVE_HOLD_EXISTS`). The first test depends on the gateway alternating requests between instances, and asserts it did.

**T5** ([t5-idempotency.test.ts](../tests/integration/t5-idempotency.test.ts)). Eight tests: sequential repeat, eight in parallel, same key with other seats (422, original still replays), replay after cancel (still the original 201), confirm replay in parallel, decision D3 (twelve replays cost no slot; a 429 is not stored), parallel copies sharing one slot at the limit, and a stored 400.

**Other files.** [holds-api](../tests/integration/holds-api.test.ts) (26 tests: contract shape, all or nothing, one active hold, overdue-hold reuse, 400 cases, 404, confirm, cancel, identity including 50 Arabic characters, latin1 names, health), [waitlist](../tests/integration/waitlist.test.ts) (16: FIFO, skipping, adjacency, the gate, expiry offers, ineligible users, endpoints), [schema](../tests/integration/schema.test.ts) (9 writes the database must refuse itself).

## 3. Isolation

- Each file or test creates its own event `test-<uuid>` with 500 seats and drops it afterwards. `dropTestEvent` refuses any id not starting with `test-`.
- Each test makes new users, so rate-limit keys and holds never leak. Redis keys expire after 60 s on their own.
- One test reads the seeded `summer-concert-2027` and changes nothing in it.
- `idempotency_records` rows are not event-scoped and are not dropped; keys are random, so they cannot collide. Hourly clean-up removes them.
- T3 restarts the workers in `afterAll`, so a failure does not leave the stack without workers.
- Global setup ([global-setup.ts](../tests/support/global-setup.ts)) stops the run once, with an instruction, if `/health` is not `ok`.
- Setting `TEST_DATABASE_URL` to a production database would let the tests write there; the only guard is the `test-` prefix on deletes.

## 4. What the Phase 0 self-check showed

Source: [evidence/phase0-test-selfcheck.txt](../evidence/phase0-test-selfcheck.txt). It ran the tests against a **stand-in**: one Node server posing as two instances, real PostgreSQL 18.7, an in-memory limiter, two real worker processes that poll the database, and a fake `docker` command. No RabbitMQ, Redis, NestJS, Nginx or Docker. It is not evidence for T1 to T5. What it recorded, exactly:

- With no services, global setup stopped with its instruction. Unit tests failed before any code existed, as intended, then 12 passed against throwaway code.
- 8 of the 16 tests added after the design review failed against the first design, as intended, and so did one older test that gained an assertion.
- Three clean integration runs gave 67 passed and 1 failed each, and so did three more after two tests were tightened. The one failure is the duplicate-message test, which needs RabbitMQ.
- Five deliberately broken variants were each caught. One, on the current suite: allocation that skips a waiter whose hold is overdue (caught by its own test in 3 of 3 runs). Four, on the earlier 52-test suite: `now()` instead of `clock_timestamp()` (caught only by the late-confirm test; the 50 random races did **not** catch it); `Idempotency-Key` ignored (5 T5 tests); no handoff gate (the stranger test and the T3 kill test); rate limit counted per instance (both T4 tests and the D3 test).

What was **not** learned: whether the real worker's write order and query text match what T3 expects, whether RabbitMQ behaves as designed, and how any test behaves with real Redis. The evidence file shows two RabbitMQ ports, because the planned host port changed from 55672 to 15673 between runs.

## 5. Weaknesses in the existing tests

1. **T2's 50 races rarely meet the worker.** The relay polls every 250 ms ([SPEC §5](../SPEC.md#5-background-work-r10)), so the worker usually acts well after the deadline, while the confirms land within about 30 ms of it. The runs mostly test the deadline decision. The case where a confirm and the worker's expiry both wait for the lock is only hit by chance. This is reasoning from the design, not a measurement; the test prints how many runs each side won and asserts that both sides won at least once. The queue case is no longer left to chance: `tests/core/confirm-vs-expiry.test.ts` queues a real confirm and the worker's expiry behind the event lock, in both orders, and checks one consistent result (K02).
2. **T3 depends on implementation details.** It needs the worker to insert the offer hold before updating seats (the foreign keys force this order) and a seat-update query whose text contains `update` and `seats`. It fails loudly, not silently, if either changes.
3. **The duplicate-delivery test has never run, not even against the stand-in.** It needs a real RabbitMQ. It also looks only one second after the queue is empty: it sees a message refused at once, and a handler that throws if `last_error` was written, but not a message that reaches the dead-letter queue after its retries (about 30 s). Task I01 has a slower test for that.
4. **Retry-After is checked for shape, not accuracy.** The value is only compared with 1 to 60.
5. **No test reads Redis.** `TEST_REDIS_URL` is defined and never used, so "shared Redis state" is shown only through behaviour.
6. **No exact-boundary test.** Equality (`T = expires_at` means expired) cannot be reached through HTTP; it needs a database fixture. Planned as `tests/core/deadline.test.ts` in task D04.
7. **Lock order is tested only by outcome.** Nothing checks that the application takes the locks in the documented order.

8. **No invariant for more than six seats per hold.** `tests/invariants.sql` checks only for holds with no seats. T3 fills a section with one 98-seat hold, so such a check would first need a different way to fill it. The limit itself is tested through the API.
9. **`GET /me` has no index that starts with the user** on `holds` and `waitlist_entries`. With one event this should not matter; task J01 looks at the query plan before adding one.

## 6. Gaps against the owner's list

The list is brief §12.2. "Covered" means a test exists, not that it has run on the app.

| Area | Covered | Still to write |
|---|---|---|
| Input and API | Missing, blank and long user id; 0, 7, duplicate, unknown seats; bad section and count; 404 for hold, confirm and waitlist; 204 with no body | Malformed JSON; body over 16 KB (413); bad `Idempotency-Key`; unknown event on `GET` endpoints; 500 shape; gateway 502 and 504 shape; `X-Request-Id`, `Cache-Control` |
| Ownership | Other user's confirm and cancel; `/me` isolation; all or nothing; simultaneous holds, same user; 9 direct database refusals | Multi-section hold released into two sections |
| Hold lifecycle | 10-minute interval; before and after the deadline; late confirm behind a lock; confirm vs cancel; repeated terminal actions | Exact equality; hold seats kept after release |
| Idempotency | Sequential, parallel, 422 on other seats, confirm replay, stored errors, D3 | 422 for another target or operation; same key by two users; 24-hour expiry; crash between commit and response |
| Rate limiter | Across instances; simultaneous; one user only | Window reset after 60 s; exact `Retry-After`; Redis down returns 503 for holds and replays still work |
| Waitlist | FIFO and skipping; adjacent and fallback seats; gate; ineligible user and recheck; offer after a hold expires | An offer that lapses: seats released, entry stays `offered`, user can join again. Tie-break at equal `joined_at`; leave racing an offer; release across sections |
| Broker and worker | Duplicate message; SIGKILL during allocation | Real kill between commit and ack; early expiry message; relay dies before publish or after confirm; stale claim; poison message to DLQ; broker restart; repair of stuck handoff; both workers consuming |
| Infrastructure | `/health`; both API instances answer | Fresh clone; restart keeps data; repeat seed; one API down; graceful shutdown; each dependency down |
| Browser | None | All of it: identity, 500 seats, six-seat limit, 2 s freshness, countdown, offer notice, bookings, errors, Arabic layout, timezones |
| Coverage | None | Branch coverage of the domain code (target in the brief: 90%) |
| Load | None | 1,000-user script and SQL check |

## 7. Commands (planned)

No `package.json` exists yet. Run everything from the repository root: the worker helper calls `docker compose` in the current directory.

| Step | Command |
|---|---|
| Install | `npx pnpm@12.29.0 install --frozen-lockfile` |
| Start the stack | `docker compose up -d --wait` |
| All tests | `npm test` |
| Unit only | `npm test -- --project unit` |
| Load | `npm run load` |

Defaults point at `localhost:8080`, PostgreSQL at `127.0.0.1:15432`, RabbitMQ at `127.0.0.1:15673`. `GATEWAY_URL`, `TEST_DATABASE_URL`, `TEST_REDIS_URL` and `TEST_AMQP_URL` override them ([env.ts](../tests/support/env.ts)). Do not run the load script and the integration tests together: T3 stops the workers.

When real runs exist, their output belongs in `evidence/` with the command, exit code and counts, and [REQUIREMENTS.md](../REQUIREMENTS.md) is updated from it.
