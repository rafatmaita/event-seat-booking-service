# Testing strategy

The acceptance table is [SPEC §10](../SPEC.md#10-acceptance). This file says how the tests work, why they can be trusted, what the Phase 0 self-check showed, and what is still not tested. The tests have been run against the real stack; the output is in [evidence/](../evidence/) (see the table in [README.md](../README.md#evidence)). Commands are in section 7.

## 1. Levels

| Level | Where | Needs | Purpose |
|---|---|---|---|
| Unit | [tests/unit](../tests/unit) | No services, but `npm run build` first (some tests import the built packages; `npm test` builds for you) | Pure rules (allocation order, fingerprint, user-id decoding), configuration, log redaction, the Nginx and Compose files, the load report, the web page's helper code |
| Core | [tests/core](../tests/core) | The Compose PostgreSQL (after a build) | Transactional code called directly: deadline equality, release, relay, reconciler, consumer, a real deadlock, confirm against expiry in both orders, the broker through a proxy |
| Integration | [tests/integration](../tests/integration) | The whole stack from `docker compose up` | Real HTTP through the gateway, real database, real workers. T1 to T5 live here |
| Resilience | [tests/resilience](../tests/resilience) | The whole stack; stops, pauses and kills its containers | Outages and crashes. Slow (minutes), with its own config file; **not part of `npm test`** |
| Invariants | [tests/invariants.sql](../tests/invariants.sql) | A database | Every returned row is a violation; zero rows expected |
| Browser | [tests/e2e](../tests/e2e) | Playwright 1.66.0 (Chromium) against the page at :3000 | Page behaviour, Arabic layout, freshness, focus, the countdown |
| Load | [tests/load](../tests/load) | The stack | 1,000 users, then database checks; see [PERFORMANCE_STRATEGY.md](PERFORMANCE_STRATEGY.md) |

Counts of the saved runs are in [REQUIREMENTS.md](../REQUIREMENTS.md#evidence-used-in-this-file), with the file that shows each. Counts grow as tests are added, so none is repeated here.

The runner is Vitest (D1). [vitest.config.ts](../vitest.config.ts) has the projects `unit`, `core` and `integration`. The integration project turns file parallelism off, because T3 kills and restarts the shared workers and no other file may run meanwhile. Vitest's documentation lists `fileParallelism` as a per-project setting (checked 2026-12-15).

## 2. How T1 to T5 work, and why they are trustworthy

Common to all: users and events are created for the test, assertions are made on both the HTTP answer and the database, and the database result is checked with the invariants file.

**T1** ([t1-same-seat.test.ts](../tests/integration/t1-same-seat.test.ts)). 200 distinct users send a hold for `B-4-7` in one `Promise.all` through the gateway. Asserts one 201, 199 × 409 each with `SEAT_UNAVAILABLE` and the seat listed, and that **two different `X-Instance-Id` values** answered, so the race crossed processes. Then asserts in SQL: exactly one hold, exactly one non-free seat, no booking. Limit: `Promise.all` starts the requests in one tick but is not a true start barrier.

**T2** ([t2-confirm-vs-expiry.test.ts](../tests/integration/t2-confirm-vs-expiry.test.ts)). Three tests:
- *50 races.* Each run takes a fresh hold, moves its deadline to about 400 ms ahead using the database clock (`expireIn` shifts `created_at` too, so the hold still lasts 10 minutes and no production value changes), waits 200 to 460 ms, then confirms. The worker is not told anything; it picks up its own expiry. Each run must end as booked (booking, `booked` seat) or as `expired` with a `free` seat and `HOLD_EXPIRED`.
- *Late confirm behind the lock.* The test locks the event row, queues a confirm before the deadline, waits until the confirm is waiting for the lock, lets the deadline pass, then releases. The confirm must fail. This is the test that catches `now()`.
- *Early confirm.* Confirm 1.5 s before the deadline wins, and the later expiry changes nothing.

**T3** ([t3-worker-crash.test.ts](../tests/integration/t3-worker-crash.test.ts)). Two tests:
- *Real crash.* Section E is filled except two seats. One user holds them, two others wait. The test kills both workers with SIGKILL (`docker compose kill -s SIGKILL`), cancels the hold (the API still works), locks one released seat row from the test, starts the workers, and waits until a worker has inserted the offer hold and is blocked updating that seat. Then it kills the workers again and releases the lock. No code in the worker is changed for the test. It then checks nothing from the dead transaction survived and the work is still owed, restarts the workers, and checks the first waiter has the offer and the second still waits at position 1.
- *Duplicate delivery.* After a normal allocation the test publishes ten copies of the same message straight to the exchange and checks that offers and `completed_at` do not change, that `booking.dlq` did not grow and that `last_error` is unchanged. This **simulates** a crash between commit and ack; no process is killed in that window.

**T4** ([t4-rate-limit.test.ts](../tests/integration/t4-rate-limit.test.ts)). Three tests. Fifteen holds from one user. Each successful hold is cancelled so R2 does not hide the limiter. A third request (`GET /me`) per round changes the proxy's alternation, so holds reach both instances; the test asserts that. Expects 10 × 201 then 5 × 429 with a `Retry-After` between 1 and 60. A second test sends 15 at once and expects exactly 5 × 429 among them (one 201, nine `ACTIVE_HOLD_EXISTS`). A third test checks that the limit belongs to one user. The first test depends on the gateway alternating requests between instances, and asserts it did.

**T5** ([t5-idempotency.test.ts](../tests/integration/t5-idempotency.test.ts)). Eight tests: sequential repeat, eight in parallel, same key with other seats (422, original still replays), replay after cancel (still the original 201), confirm replay in parallel, decision D3 (twelve replays cost no slot; a 429 is not stored), parallel copies sharing one slot at the limit, and a stored 400.

**Other files.** [holds-api](../tests/integration/holds-api.test.ts) (contract shape and order, all or nothing, one active hold, overdue-hold reuse, 400 cases, 404, confirm, cancel, identity including 50 Arabic characters and latin1 names, health), the waitlist files `waitlist`, `waitlist-order`, `waitlist-edges` and `waitlist-sections` (FIFO, skipping, adjacency, the gate, expiry offers, ineligible users, positions, endpoints, offers across sections), [schema](../tests/integration/schema.test.ts) (writes the database must refuse itself), [error-contract](../tests/integration/error-contract.test.ts) and [gateway-errors](../tests/integration/gateway-errors.test.ts) (bad JSON, 413, headers too long, Nginx's own answers in the JSON shape), `idempotency-rules`, `rate-limit-window`, `me`.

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

## 5. Weaknesses in the tests, as known now

1. **T2's 50 races rarely meet the worker.** The relay polls every 250 ms ([SPEC §5](../SPEC.md#5-background-work-r10)), so the worker usually acts well after the deadline, while the confirms are sent from 200 ms before the deadline to 60 ms after it (steps of 10 ms; seven of the 27 steps are within 30 ms of it, so the close race is met, and a slow machine still lets the early ones win). The runs mostly test the deadline decision. This is reasoning from the design, not a measurement; the test prints how many runs each side won and asserts that both sides won at least once. The queue case is no longer left to chance: `tests/core/confirm-vs-expiry.test.ts` queues a real confirm and the worker's expiry behind the event lock, in both orders, and checks one consistent result (K02).
2. **T3 depends on implementation details.** It needs the worker to insert the offer hold before updating seats (the foreign keys force this order) and a seat-update query whose text contains `update` and `seats`. It fails loudly, not silently, if either changes.
3. **No kill exactly between commit and acknowledgement.** That window cannot be forced from outside without a hook in the worker, and the rules forbid one. The T3 duplicate test and `tests/resilience/crash-before-ack.test.ts` (ten SIGKILL rounds, and a 45 s wait) check that a repeated delivery changes nothing, but they do not claim to hit the window.
4. **Retry-After is checked for range, not accuracy.** T4 compares it with 1 to 60. The window itself is tested in `rate-limit-window.test.ts` by moving the Redis scores back, not by waiting a minute.
5. **Equality at the deadline is not reachable through HTTP.** It is tested in `tests/core/deadline.test.ts` (one microsecond before, exactly at, one microsecond after).
6. **Lock order is tested only by outcome.** Nothing checks that the application takes the locks in the documented order. A real deadlock test (`tests/core/deadlock-error.test.ts`) checks that a deadlock would be reported as one.
7. **Invariants.** `tests/invariants.sql` has no check for more than six seats per hold. The limit itself is tested through the API.
8. **Several tests were not shown to fail on broken code.** Where a test was run against broken code, [evidence/review.md](../evidence/review.md), [evidence/integration-tests.txt](../evidence/integration-tests.txt) and [evidence/resilience-tests.txt](../evidence/resilience-tests.txt) say so; a test they do not name was not shown to fail on broken code.
9. **Coverage.** Branch coverage of `packages/booking-core` is 57.14% (64 of 112 branches) against the 90% target: **missed**. The use cases that are at 0% are reached only through HTTP against the containers, which this measurement does not instrument. See [evidence/coverage.txt](../evidence/coverage.txt). No test was added to raise the figure.
10. **Redis state is read directly in only a few tests.** `rate-limit-window.test.ts` uses its own `ioredis` client to move scores; every other check of "shared Redis state" is through behaviour.

## 6. What is still not tested

"Not tested" means no test exists. Everything else in SPEC section 6 and the failure table has a test, listed in [REQUIREMENTS.md](../REQUIREMENTS.md).

| Area | Not tested |
|---|---|
| Broker and worker | A failed acknowledgement (row 9 of [FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md)); a real kill between commit and acknowledgement (item 3); both workers processing messages at the same time (`broker-outage.test.ts` only checks that each has its consumers); a live RabbitMQ resource alarm; a lost broker volume ([FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md) row 17) |
| Rate limiter | The exact value of `Retry-After` |
| Browser | A native speaker's review of the Arabic text (not a test; not done); a forward jump of the device clock while answers arrive |
| Operations | Alerts and dashboards (K03 was cut) |
| Scale | Anything near 50,000 seats |

## 7. Commands

Run everything from the repository root: the helpers call `docker compose` in the current directory.

| Step | Command |
|---|---|
| Install | `npx pnpm@12.29.0 install --frozen-lockfile` |
| Start the stack | `docker compose up -d --build --wait` |
| Unit, core and integration | `npm test` (builds first) |
| One project | `npm run test:unit`, `npm run test:core`, `npm run test:integration -- <file>` |
| Resilience | `npm run test:resilience` |
| Browser | `npm run test:e2e` |
| Branch coverage | `npm run coverage` |
| Load | `npm run load` |

Defaults point at `localhost:8080`, PostgreSQL at `127.0.0.1:15432`, RabbitMQ at `127.0.0.1:15673`. `GATEWAY_URL`, `TEST_DATABASE_URL`, `TEST_REDIS_URL` and `TEST_AMQP_URL` override them ([env.ts](../tests/support/env.ts)). Do not run the load script and the integration or resilience tests together: T3 and the resilience tests stop the workers.

Real runs are saved in `evidence/` with the command, exit code and counts, and [REQUIREMENTS.md](../REQUIREMENTS.md) is written from them.
