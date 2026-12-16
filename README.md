# Event Seat Booking Service

A seat booking service for one venue event with 500 seats and many people who want the same seats at once. A person holds 1 to 6 seats for 10 minutes, confirms them into a booking, cancels, or joins a waitlist for a section. The service has to stay correct when many requests collide and when a background worker dies. This repository builds it and shows, with tests and saved output, that it does.

It has two API instances and two background workers behind one gateway. PostgreSQL owns every seat and every piece of background work. RabbitMQ only delivers work that PostgreSQL has already recorded. Redis only counts hold requests. A small web page (English and Arabic) lets a person use it.

The full rules are in [SPEC.md](SPEC.md). The short design essay is [DESIGN.md](DESIGN.md). Which rule is proved by which test is in [REQUIREMENTS.md](REQUIREMENTS.md).

## Start it

You need Docker with Compose. To run the tests and the load script you also need Node 24 (the load script is a TypeScript file that Node 24 runs directly). pnpm is used through `npx`, so nothing is installed globally.

```bash
docker compose up -d --build --wait
```

No `.env` file is needed. The first start builds two images, which takes a few minutes on a clean machine. When it ends, nine services are healthy:

| Address | What |
|---|---|
| http://localhost:3000 | The web page |
| http://localhost:8080 | The API, through the gateway |
| http://localhost:8080/docs | API documentation (OpenAPI), also without a user header |

PostgreSQL, Redis and RabbitMQ are published only on `127.0.0.1` (ports 15432, 16379 and 15673), so the tests on the host can reach them. All five ports must be free. 15432, 16379 and 15673 can be moved with `POSTGRES_HOST_PORT`, `REDIS_HOST_PORT` and `RABBITMQ_HOST_PORT`; then also set `TEST_DATABASE_URL`, `TEST_REDIS_URL` and `TEST_AMQP_URL` for the tests (see `.env.example` and [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md)).

Check it:

```bash
curl -s localhost:8080/health
curl -s -H 'X-User-Id: sam' localhost:8080/events/summer-concert-2027
```

The seeded event is `summer-concert-2027` (20 June 2027, 20:00, Asia/Amman) with 500 free seats in sections A to E. Starting again never resets seats.

## Tests

```bash
npx pnpm@12.29.0 install --frozen-lockfile   # once, on the host
npm test                                      # unit, core and integration (builds first)
```

The integration tests talk to the running stack, so start it first (above). If it is not running they stop at once with `Services are not ready`.

| Command | What it runs | Needs |
|---|---|---|
| `npm test` | Unit, core and integration tests. T1 to T5 are in the integration part | The stack |
| `npm run test:unit` | Unit tests only | No Docker, but run `npm run build` once first: some unit tests import the built packages, and without it 4 files fail with `Failed to resolve entry for package` |
| `npm run test:resilience` | Slow tests that stop, pause and kill containers (database restart, broker outage, worker crash, and so on). Not part of `npm test`. They take many minutes and leave the stack healthy; run them in batches (`npm run test:resilience -- <file>`) if your terminal limits a command's time | The stack |
| `npm run test:e2e` | Browser tests with Playwright against the page on port 3000 | The stack, and once: `npx playwright install chromium` |
| `npm run coverage` | Branch coverage of `packages/booking-core` | The stack |
| `npm run typecheck`, `npm run lint`, `npm run format:check` | Static checks | After `npm run build` for lint |

Do not run the resilience tests, the integration tests and the load script at the same time: some of them stop the workers.

The five acceptance tests of [SPEC §10](SPEC.md#10-acceptance) are the files `tests/integration/t1-same-seat.test.ts` to `t5-idempotency.test.ts`. After the integration tests that change seats and after every load run, the check in `tests/invariants.sql` must return no rows.

## Load script

```bash
npm run load
```

It creates its own 500-seat event, so it can be repeated and never fills the Summer Concert. 1,000 simulated users start within a window (10 seconds by default; `--window 60` spreads them over a minute). Each reads the seat map, holds 1 to 4 random free seats and confirms if the hold succeeds. The 500 seats run out early, so about 800 of the 1,000 users find no free seat and send no hold; the p95 covers all requests, mostly seat-map reads. It prints the seats booked, the double bookings found in the database, the failed requests by error code, the p95 response time and the run time. It exits 1 if a check fails. Options: `--users`, `--window`, `--seed`, `--event`.

### What the runs showed

Full output and the setup: [evidence/load-test-results.txt](evidence/load-test-results.txt).

- **Correctness:** zero double bookings and exit code 0 in every recorded run.
- **Speed, users arriving over a minute (`--window 60`):** the target of p95 under 500 ms was met in every recorded run. Three runs kept in full gave 10, 11 and 11 ms. The highest figure recorded is 372 ms, quoted in the evidence file from the work record; its full output was not kept.
- **Speed, users arriving within 10 seconds (the default, a harder test):** the target was **missed in some runs**. Kept output shows p95 of 555, 2084, 3451 and 3380 ms in four runs, against 22 to 311 ms in the other 11 of those 15 runs. The evidence file also quotes 2503 and 1557 ms from the work record, without their output. Before those 15, 14 exploratory runs with an earlier version of the script (no per-operation lines, only the p95 kept) were also made at the 10 second window. Five of them missed: 3104, 670, 1115, 3810 and 889 ms, so the worst figure recorded is 3810 ms. Six later runs on the final code of the review task gave p95 of 7, 8 and 8 ms at the 10 second window and 10, 11 and 11 ms with `--window 60`.
- **Cause:** suspected, not proven. Writes for one event wait for one lock, and the time the database needs to flush its log to disk grew in the slowest runs that were measured. The slow runs fit slow disk flushes on the host while other containers on the machine were busy. The flush time was not measured in every slow run. Nothing was changed in the application for this.

## Stop and clean up

| Command | Effect |
|---|---|
| `docker compose stop` | Stops the services. All data stays |
| `docker compose up -d --wait` | Starts them again. Seats, bookings and queues are still there |
| `docker compose down` | Removes containers and networks of this project. **The volumes stay**, so the next start keeps all data |
| `docker compose down -v` | Also deletes the two volumes of this project (`postgres-data`, `rabbitmq-data`). **Every booking, hold and waitlist entry is lost**; the next start has 500 free seats again |

Run these in the project folder: they only touch this Compose project. Do not use `docker system prune` or `docker volume prune` for this; they reach other projects.

`bash scripts/verify-clean-clone.sh` clones the repository, starts it in a separate Compose project with its own images, checks it, runs the tests and the load script, and removes only what it created. It refuses to run while ports 8080, 3000, 15432, 16379 or 15673 are busy, so stop the main stack first with `docker compose stop`. Its saved output is [evidence/clean-clone.txt](evidence/clean-clone.txt).

## API

Every request needs an `X-User-Id` header (1 to 50 characters; Arabic names work). Details and every error code: [SPEC §6](SPEC.md#6-http-api) and `/docs`.

| Endpoint | Success | Errors |
|---|---|---|
| `GET /events/:eventId` | 200 | 404 |
| `GET /events/:eventId/seats` | 200, 500 seats, each `free`, `held`, `booked` or `mine` | 404 |
| `POST /events/:eventId/holds` | 201 `{holdId, seatIds, status, expiresAt}` | 400, 404, 409 `SEAT_UNAVAILABLE` or `ACTIVE_HOLD_EXISTS`, 422, 429, 503 |
| `POST /holds/:holdId/confirm` | 200 `{bookingId, seatIds}` | 404, 409 `HOLD_EXPIRED` or `HOLD_NOT_ACTIVE`, 422 |
| `DELETE /holds/:holdId` | 204 | 404, 409 |
| `POST /events/:eventId/waitlist` | 201 `{entryId, section, count, status, position}` | 400, 404, 409 |
| `DELETE /waitlist/:entryId` | 204 | 404 |
| `GET /me` | 200 `{activeHold, bookings, waitlist}` | |
| `GET /health` | 200 `{status, database, redis}` | |

Errors always look like `{"error": {"code": "...", "message": "..."}}`.

Two examples (the printed answers are real; ids and times differ on every run):

```bash
# Hold two seats. The Idempotency-Key makes a retry safe: the same key returns the same answer.
curl -s -X POST localhost:8080/events/summer-concert-2027/holds \
  -H 'X-User-Id: sam' -H 'Content-Type: application/json' -H 'Idempotency-Key: demo-1' \
  -d '{"seatIds":["A-1-1","A-1-2"]}'

# Confirm it with the holdId from the answer above.
HOLD_ID='paste the holdId here'
curl -s -X POST "localhost:8080/holds/$HOLD_ID/confirm" -H 'X-User-Id: sam' -H 'Idempotency-Key: demo-2'
```

Answer to the hold (201):

```json
{"holdId":"9a61235f-85c2-497f-bcab-69524805b809","seatIds":["A-1-1","A-1-2"],"status":"active","expiresAt":"2026-12-16T08:05:29.061Z"}
```

Answer to the confirm (200):

```json
{"bookingId":"e7684768-73c0-4687-b768-4225eed4ffd6","seatIds":["A-1-1","A-1-2"]}
```

Sending the hold again with the same `Idempotency-Key` returns the same 201 and the same body, and creates nothing new.

## How it works, in short

- One lock per event serialises every change to seats, holds and the waitlist. Inside it the database clock is read once, so "confirm before the deadline" and "expire after it" have one consistent winner. Constraints in the database refuse a seat with two owners even if the code were wrong. See [DESIGN.md](DESIGN.md) and [SPEC §4](SPEC.md#4-how-correctness-is-achieved).
- Expiry and waitlist offers are rows in an outbox table, written in the same transaction as the change that causes them. A relay publishes them to RabbitMQ, a consumer in each worker applies them, and a reconciler re-sends anything stuck. Delivery is at least once; the effect happens once. See [SPEC §5](SPEC.md#5-background-work-r10) and [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md).
- Hold requests are limited to 10 per user per minute across both API instances, with a counter in Redis. A repeated request with the same `Idempotency-Key` returns the first answer and does not use a slot ([SPEC §7](SPEC.md#7-idempotency-and-rate-limit)).
- Other documents: [architecture](docs/ARCHITECTURE.md), [database](docs/DATABASE_DESIGN.md), [concurrency](docs/CONCURRENCY_AND_CONSISTENCY.md), [RabbitMQ](docs/RABBITMQ_DESIGN.md), [infrastructure](docs/INFRASTRUCTURE.md), [testing](docs/TESTING_STRATEGY.md), [performance](docs/PERFORMANCE_STRATEGY.md), [decision records](docs/adr).

## Why the page polls

The page asks for the seat map and `/me` once a second, pauses while the tab is hidden, and never sends overlapping requests. The alternative, server-sent events or WebSockets, needs connection state that two API instances would have to share. Polling needs none, and the budget is about 250 ms for the relay, the worker and one second of polling, under the 2 seconds the task asks for. A browser test checks that a seat taken elsewhere changes on the page within 2 seconds. The cost is two requests a second per open page, which does not scale to 50,000 seats unchanged. See [docs/adr/0007-polling-for-live-updates.md](docs/adr/0007-polling-for-live-updates.md).

## Assumptions and limits

The full list is [SPEC §11](SPEC.md#11-assumptions-and-known-limits). The ones a reader should know first:

- **The identity is only a header.** `X-User-Id` says who you are; nothing checks it, and anyone can send any name. This is not a login. Production would need real authentication.
- Two API and two worker processes give process redundancy only. PostgreSQL, Redis, RabbitMQ and the gateway are single points of failure here. This is not high availability.
- A worker that crashes is not restarted automatically (the tests need to control when it returns). The other worker carries on; `docker compose up -d` brings the dead one back.
- A waiting user who already has an active hold is passed over, because R2 allows one hold per user. The entry keeps its place and is reconsidered when that hold ends; meanwhile a later entry can get the seats.
- Joining the waitlist while enough seats are already free does not create an offer: those seats can simply be held. If an offer lapses, the entry is not put back in the queue.
- During a RabbitMQ outage holds, confirms and cancels work, and late confirms are still refused, but expired seats stay `held` until the broker returns.
- Redis down means new hold requests get 503 (no local fallback). Replays, confirm, cancel and reads still work.
- A 503 after 15 seconds ends the answer, not the work: the request can still commit afterwards. A retry with the same `Idempotency-Key` is safe.
- The page has headers against framing and content sniffing, but no full script policy (`script-src`), for the reason in SPEC §11.

## What was skipped, and what is not as good as the target

- **Monitoring (task K03) was cut.** There is no metrics endpoint, dashboard or alert. [DESIGN.md](DESIGN.md) says what would be watched. Steps for a stuck dead-letter queue are in [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) section 7.
- **Branch coverage of `packages/booking-core` is 57.14% (64 of 112 branches), below the 90% target.** The use cases at 0% are reached only through HTTP against containers, which this measurement does not instrument. No test was added to raise the number. See [evidence/coverage.txt](evidence/coverage.txt).
- **The load target** (p95 under 500 ms) was missed in some runs at a 10 second start window; see the load section above.
- **Reviews were by AI, not by a human.** Five AI reviewers read the code and a second AI reader checked each finding ([evidence/review.md](evidence/review.md)). They traced code and library sources and ran no test or request against the stack; each finding was then turned into a test where that was practical. No person has reviewed the code, so no task is marked `verified` in [TASKS.md](TASKS.md).
- **The Arabic text has not been reviewed by a native speaker.** The layout (right to left, seat ids left to right) is tested; the wording is not.
- **Continuous integration** (`.github/workflows/ci.yml`) runs the static checks, the unit tests, and the core and integration tests on a started stack. It ran green on GitHub for four earlier commits ([evidence/review.md](evidence/review.md)). For later commits, check the Actions tab. The browser tests, the resilience tests and the load run are not part of it and were run locally only.
- A few tests were not shown to fail on broken code. The ones that were shown to fail are named in [evidence/review.md](evidence/review.md), [evidence/integration-tests.txt](evidence/integration-tests.txt) and [evidence/resilience-tests.txt](evidence/resilience-tests.txt).
- No kill exactly between a commit and its acknowledgement can be forced from outside. Repeated delivery is tested; that exact window is not claimed.

## What would come next

1. Real authentication in place of the header.
2. Metrics, a dashboard and alerts (K03), starting with the outbox lag and the dead-letter depth in [DESIGN.md](DESIGN.md).
3. A native-speaker review of the Arabic, and a human review of the code.
4. Coverage that counts the code running in containers, to see whether the 90% target holds.
5. For a much larger event: cheaper seat-map reads (changes only, then server-sent events), a waiting room in front of the write path, and per-section locks in place of the one event lock ([DESIGN.md](DESIGN.md)).
6. A load run on a second machine with fast, quiet storage, to confirm or reject the disk explanation for the slow runs.

## Where the AI was wrong

An AI wrote most of this code and the first version of the plan. These are the mistakes that taught the most. The whole list, each with the phase, how it was found and the fix, is [docs/AI_MISTAKES.md](docs/AI_MISTAKES.md). "Row" below is the row number there. The record of the AI sessions that built this repository, with what it leaves out, is [docs/ai-session/README.md](docs/ai-session/README.md).

| Row | The mistake | How it was found | The fix, and what shows it |
|---|---|---|---|
| 4 | The waitlist rule skipped anyone who held an "active" hold, including a hold that had run out but was not yet processed by a worker. The next person got the seat. | A review reproduced it on PostgreSQL. All the AI's own checks had passed. | Allocation first releases the overdue holds of waiting users. Test: `a waiting user whose own hold is overdue but unprocessed still keeps their turn` in `tests/integration/waitlist.test.ts`; `tests/core/release.test.ts`. |
| 5 | Two identical requests at the same moment, with one rate-limit slot left, could get 201 and 429, which breaks idempotency exactly when a client retries. | Design review, then a test that failed. | The limiter entry is derived from the idempotency key. Test: `parallel copies of one request share one rate limit slot` in `tests/integration/t5-idempotency.test.ts`. |
| 17 | The AI assumed every temporary database failure reaches the code with an SQLSTATE. With PostgreSQL stopped, the Prisma adapter reports a different shape, so the API answered 500 where the spec says 503. | The core tests passed; stopping PostgreSQL and calling the live API showed the 500. | The adapter's shape is checked too. Tests: `tests/unit/database-errors.test.ts` and `tests/resilience/database-restart.test.ts`. |
| 23 | The countdown rounded up, and the server clock was centred in the second of its `Date` header, so right after a hold the page showed 10:01 for a hold that lasts exactly 10:00. | A browser test failed with `10:01`. | A deadline is rounded down. Test: `the countdown follows the server, not the device` in `tests/e2e/hold.spec.ts` (commit `798d023`). |
| 28 | To prove a test could fail, the AI broke the code on purpose. The broken code did not compile, the AI read only the last line of the build output, and the old image kept running. The "broken" build passed a test that must fail. | The change was not found inside the running container. | Check the container before reading the test result, and keep the whole build output. A process fix; the test is `tests/resilience/database-restart.test.ts`. |
| 34, 35 | Tests written by the AI that could not fail. The deadlock check used an error shape the AI had invented by hand; the real adapter keeps the code elsewhere, so a real deadlock was logged as an ordinary warning. T2's last assertion (`confirm + expiry = 50`) was always true. | An AI reviewer read the adapter's source and the assertion. A mutation (guard removed) was caught by the new test and not by the old suite. | `tests/core/deadlock-error.test.ts` makes PostgreSQL raise a real deadlock; `tests/core/confirm-vs-expiry.test.ts` queues both orders. Commit `f59a7dd`. |
| 36, 37, 38 | The Nginx comment said the application would answer before the gateway's 20 second limit. A request can wait 10 s for a connection and 10 s for each lock, so the waits add up past 20 s and a healthy instance could be taken out of rotation. The first two versions of the test for the fix passed with the fix switched off. | The AI reviewer's arithmetic, then a mutation run (the budget set to 60 s). | The API ends a request itself at 15 s. Test: `tests/resilience/request-deadline.test.ts`. Commits `f59a7dd` and `c1d0dda`. |
| 39 | The fix for requests that Node's parser refuses decided whether an answer had started from `socket.bytesWritten`. Behind Nginx, one connection carries many requests, so the check was wrong and the gateway answered 503. | A raw request with a control character sent through the gateway; both API instances logged `answered: false`. | The check asks the response in flight (`headersSent`). Test: `tests/unit/client-error.test.ts`. Commit `46e7d65`. |

## Evidence

Everything here was produced by commands run on this repository. Most files name their command, date, machine and code version at the top; the exceptions are listed under the table.

| File | What it shows |
|---|---|
| [evidence/README.md](evidence/README.md) | Index of every evidence file: what it shows, how it was produced, on which commit, and what it does not show |
| [docs/ai-session/README.md](docs/ai-session/README.md) | The AI session export: a cleaned transcript of the coordinator session and its sub-agents, with the redaction kinds and what is left out |
| [evidence/integration-tests.txt](evidence/integration-tests.txt) | `npm test` on the code of the review task: 55 files, 376 tests; and the 87 browser tests of that run |
| [evidence/clean-clone.txt](evidence/clean-clone.txt) | `scripts/verify-clean-clone.sh` on the final code: fresh clone, one command, 500 free seats, restart keeps data, `npm test` (55 files, 390 tests) and the load script |
| [evidence/readme-walkthrough.txt](evidence/readme-walkthrough.txt) | The commands of this README followed in a fresh clone: start, the two curl examples, `npm test` (55 files, 388 tests), the load script, stop, start, `down` and `down -v`; then `test:unit` before and after the build, `typecheck`, `lint` and `format:check` |
| [evidence/resilience-tests.txt](evidence/resilience-tests.txt), [evidence/i01-resilience.txt](evidence/i01-resilience.txt) | Outage and crash tests, with the mutation checks |
| [evidence/load-test-results.txt](evidence/load-test-results.txt) | Load runs, the samples taken during one, query plans, and the diagnosis of the slow runs |
| [evidence/coverage.txt](evidence/coverage.txt) | Branch coverage and why the target was missed |
| [evidence/review.md](evidence/review.md) | The AI review, its findings, and what was done about each |
| `evidence/phase0-*.txt` | Early checks before any code existed (a model of the design, a test-runner trial, a self-check against a stand-in). They are not evidence for the application |
| `evidence/*.png` | Screenshots of the page in both languages, on a desktop and a phone |

Where a file lacks a detail, it is missing from the file and has not been added afterwards:

- No date: `evidence/f02-npm-test.txt`, `evidence/i01-resilience.txt`, `evidence/review.md`. In `evidence/load-test-results.txt` only the K02 runs are dated; the earlier runs, including those that missed the 500 ms target, have clock times only.
- No machine: `evidence/coverage.txt`, `evidence/f02-npm-test.txt`, `evidence/i01-resilience.txt`, `evidence/review.md`, and two of the early `phase0` files (the test-runner trial and the self-check).
- No commit: `evidence/coverage.txt`, `evidence/i01-resilience.txt`, `evidence/review.md`, `evidence/load-test-results.txt` (it names the task whose code it ran), `evidence/integration-tests.txt` and `evidence/resilience-tests.txt` (they name the task, not a hash), and the three `evidence/phase0-*.txt` files (they were made before any code existed). `evidence/load-test-results.txt` names commits only for its later quoted runs.
