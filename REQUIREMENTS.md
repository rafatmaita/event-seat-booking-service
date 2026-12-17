# Requirements traceability

Every requirement, where it is specified, which test or check shows it, and where the output of the run is saved. The statuses use the same words as the legend in [TASKS.md](TASKS.md):

- **tested**: the check ran against the real stack (or, for unit tests, on its own) and gave the expected result. The output is in [evidence/](evidence/), listed at the end of this file. Where the proving-test column names something that is *not* tested, that part is a known gap.
- **skipped**: left out on purpose; the reason is in the row.
- **planned**: not done by the end of L01. These are the submission steps (L03) and a runbook that was not written.
- **verified** is **not used**. It means tested and reviewed by someone other than the author. The reviews of this project were made by AI readers ([evidence/review.md](evidence/review.md)); no person has reviewed the code, so no row claims `verified`.

A run of a test file is not a proof that the rule holds in every case. The "proving test" column says which case the test covers.

**Sources.** E§n is the employer's task, section n. B§n is the owner's engineering brief, section n. D1 to D5 are the decisions in [SPEC.md](SPEC.md) section 2. Where the brief and SPEC.md differ, SPEC.md wins; the differences are listed at the end. **Priority.** Critical: checked first by the employer, and done before anything else (R1, R5, R7, R8, R10, T1 to T5). Required: stated by the employer. Owner: added by the owner and required. Optional: dropped before any Critical item.

Test links use short names: files in [tests/integration/](tests/integration/), [tests/unit/](tests/unit/) and [tests/e2e/](tests/e2e/) (the browser tests, such as `hold.spec.ts`); `inv` is [tests/invariants.sql](tests/invariants.sql); `schema` is [schema.test.ts](tests/integration/schema.test.ts); `holds-api` is [holds-api.test.ts](tests/integration/holds-api.test.ts); `waitlist` is [waitlist.test.ts](tests/integration/waitlist.test.ts).

## 1. Rules R1 to R10

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| R1 | A seat belongs to at most one active hold or booking at any moment | E§3 | Critical | [SPEC §4.2](SPEC.md#42-the-database-refuses-bad-states-on-its-own); [schema.sql](docs/schema.sql); [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) | [T1](tests/integration/t1-same-seat.test.ts); `schema` (R1 rows); `inv` R1 checks after the integration tests that change seats and in the load run. Evidence: [integration-tests.txt](evidence/integration-tests.txt), [load-test-results.txt](evidence/load-test-results.txt) | tested |
| R2 | At most one active hold per user per event | E§3 | Required | SPEC §4.2; schema.sql (`holds_one_active_per_user`) | `holds-api` "one active hold per user"; [T4](tests/integration/t4-rate-limit.test.ts) parallel; `schema` R2; `inv` R2 | tested |
| R3 | A hold is all or nothing; 409 lists every unavailable seat | E§3 | Required | [SPEC §4.3](SPEC.md#43-operations), [§6](SPEC.md#6-http-api) | `holds-api` "all or nothing" | tested |
| R4 | A hold expires exactly 10 minutes after creation, by the database clock | E§3 | Required | SPEC §4.1, §4.2; schema.sql (`hold_lasts_ten_minutes`) | `holds-api` "lasts exactly 10 minutes"; `schema` R4; [deadline.test.ts](tests/core/deadline.test.ts) (one microsecond before, at, and after the deadline) | tested |
| R5 | Confirm succeeds only if active and before expiry; confirm vs expiry has one consistent winner | E§3 | Critical | SPEC §4.1, §4.3; [docs/CONCURRENCY_AND_CONSISTENCY.md](docs/CONCURRENCY_AND_CONSISTENCY.md) | [T2](tests/integration/t2-confirm-vs-expiry.test.ts); [confirm-vs-expiry.test.ts](tests/core/confirm-vs-expiry.test.ts) (both orders behind the event lock); `holds-api` confirm vs cancel; `schema` R5; `inv` R5 | tested |
| R6 | A user can cancel their own active hold; seats are released at once | E§3 | Required | SPEC §4.3, [§4.4](SPEC.md#44-why-the-handoff-gate-exists) | `holds-api` "cancel releases at once"; `waitlist` "nobody waiting" | tested |
| R7 | Released seats go to the first fitting waiting entry, adjacent seats preferred, one offer per entry, one entry per seat; otherwise back on sale | E§3 | Critical | SPEC §4.3, §4.4; [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | `waitlist`, `waitlist-order`, `waitlist-edges`, `waitlist-sections`; [allocation.test.ts](tests/unit/allocation.test.ts); [release.test.ts](tests/core/release.test.ts); [T3](tests/integration/t3-worker-crash.test.ts); `inv` R7 | tested |
| R8 | At most 10 hold requests per user per minute across all instances; 429 with `Retry-After` | E§3 | Critical | [SPEC §7.2](SPEC.md#72-rate-limit-r8), [§7.3](SPEC.md#73-order-of-checks-on-post-holds-and-the-r8r9-conflict-d3) | T4 (3 tests); [rate-limit-window.test.ts](tests/integration/rate-limit-window.test.ts) (window reset after 61 s of shifted scores, a 429 key usable after the wait); T5 D3 and shared-slot tests; [redis-outage.test.ts](tests/resilience/redis-outage.test.ts) (stopped and frozen Redis give 503). Not tested: the exact value of `Retry-After` (only the range 1 to 60) | tested |
| R9 | Idempotency-Key on hold and confirm: same key returns the first response for 24 hours; different body 422 | E§3 | Required | [SPEC §7.1](SPEC.md#71-idempotency-r9), §7.3 | T5 (8 tests); [idempotency-rules.test.ts](tests/integration/idempotency-rules.test.ts) (24-hour expiry, two users with one key, bad keys, server errors not stored); [request-rules.test.ts](tests/unit/request-rules.test.ts); [api-crash.test.ts](tests/resilience/api-crash.test.ts) | tested |
| R10 | Two or more workers; each expiry and offer happens exactly once, even through a crash | E§3 | Critical | [SPEC §5](SPEC.md#5-background-work-r10); [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md); [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md) | T3 (2 tests); T2 through the worker; [tests/resilience](tests/resilience) (crash before ack, relay crash, frozen worker, poison message, broker outage, graceful shutdown); `inv` R10. Not tested: a kill exactly between commit and ack (cannot be forced from outside) | tested |

## 2. Tests T1 to T5

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| T1 | 200 users, one seat, both instances: one 201, 199 × 409 | E§7 | Critical | [SPEC §10](SPEC.md#10-acceptance); [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) | [t1-same-seat.test.ts](tests/integration/t1-same-seat.test.ts). Run: [integration-tests.txt](evidence/integration-tests.txt) | tested |
| T2 | 50 confirm and expiry races through the real worker, each ending booked or released | E§7 | Critical | SPEC §10 | [t2-confirm-vs-expiry.test.ts](tests/integration/t2-confirm-vs-expiry.test.ts) (3 tests), with [confirm-vs-expiry.test.ts](tests/core/confirm-vs-expiry.test.ts) | tested |
| T3 | A worker killed in the middle of allocation: no seat or entry offered twice, work completes after restart | E§7 | Critical | SPEC §10 | [t3-worker-crash.test.ts](tests/integration/t3-worker-crash.test.ts) (2 tests: a real SIGKILL mid-offer; the duplicate delivery after commit is simulated) | tested |
| T4 | 15 requests from one user across both instances: 10 pass the limiter, 5 get 429 | E§7 | Critical | SPEC §10 | [t4-rate-limit.test.ts](tests/integration/t4-rate-limit.test.ts) (3 tests) | tested |
| T5 | Same key twice, and in parallel: one hold, identical status and body | E§7 | Critical | SPEC §10 | [t5-idempotency.test.ts](tests/integration/t5-idempotency.test.ts) (8 tests) | tested |
| T-INV | `tests/invariants.sql` returns zero rows after the integration tests that change seats and after every load run | SPEC §10 | Critical | SPEC §4.2 | `expectNoViolations` in the integration tests; the load script checks it in a REPEATABLE READ snapshot ([verify.ts](tests/load/verify.ts), [load-verify.test.ts](tests/core/load-verify.test.ts)) | tested |

## 3. API

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| API1 | `GET /events/:eventId` returns id, name, UTC start, timezone, sections; 404 `EVENT_NOT_FOUND` | E§4 | Required | [SPEC §6](SPEC.md#6-http-api) | `holds-api` "is the Summer Concert at 20:00 in Amman, with 500 seats"; [error-contract.test.ts](tests/integration/error-contract.test.ts) (unknown event is 404 `EVENT_NOT_FOUND`) | tested |
| API2 | `GET /events/:eventId/seats` returns 500 items with `free`, `held`, `booked`, `mine`; pending seats never shown free | E§4 | Required | SPEC §6, [§4.5](SPEC.md#45-what-users-see-while-work-is-pending) | `holds-api` "contract order" and "returns the contract shape"; `me` "an overdue hold is neither active nor mine"; [deadline.test.ts](tests/core/deadline.test.ts); the browser seat-map tests | tested |
| API3 | `POST /events/:eventId/holds` with 201, 400, 409 (two codes), 422, 429, 503 | E§4 | Required | SPEC §6 | `holds-api`; T1, T4, T5; [redis-outage.test.ts](tests/resilience/redis-outage.test.ts) and [database-restart.test.ts](tests/resilience/database-restart.test.ts) (503) | tested |
| API4 | `POST /holds/:holdId/confirm` with 200, 404, 409 (two codes), 422 | E§4 | Required | SPEC §6 | `holds-api` (confirming); T2; T5 (replay); `me` "confirm with a key used for a hold is 422" | tested |
| API5 | `DELETE /holds/:holdId` returns 204 empty, 404 or 409 | E§4 | Required | SPEC §6 | `holds-api` "cancel releases at once, returns an empty 204" | tested |
| API6 | `POST /events/:eventId/waitlist` with 201, 400, 409 `ALREADY_ON_WAITLIST` | E§4 | Required | SPEC §6 | `waitlist`, `waitlist-edges` (one 201 and one 409 `ALREADY_ON_WAITLIST`, one waiting entry) | tested |
| API7 | `DELETE /waitlist/:entryId` returns 204; own repeat is a no-op; other's or unknown is 404 | E§4 | Required | SPEC §6 | `waitlist` "leaving is safe to repeat"; `waitlist-edges` | tested |
| API8 | `GET /me` returns active hold, bookings, waitlist with positions | E§4 | Required | SPEC §6 | `holds-api`; `me`; `waitlist` (offers); `waitlist-order` (positions) | tested |
| API9 | `GET /health` returns 200 with database and Redis status, also without the user header | E§4; SPEC §6 | Required | SPEC §6 | `holds-api` "health reports both connections"; [gateway-errors.test.ts](tests/integration/gateway-errors.test.ts) | tested |
| API10 | Error envelope `{error: {code, message}}`; `unavailable` in two places | E§4; SPEC §6 | Required | SPEC §6 | [error-contract.test.ts](tests/integration/error-contract.test.ts) (the OpenAPI document lists exactly the codes of SPEC section 6 for each operation); `holds-api` "all or nothing" | tested |
| API11 | Identity: `X-User-Id` required, 1 to 50 characters, UTF-8 first then latin1, counted in characters | E§2; SPEC §6 | Required | SPEC §6 | `holds-api` (identity, 50 Arabic characters, latin1 names); [request-rules.test.ts](tests/unit/request-rules.test.ts); Arabic user in the browser tests | tested |
| API12 | Malformed UUID in a path is 404; other users' ids are 404 | SPEC §6; E§4 | Required | SPEC §6 | `holds-api` "the same 404"; [uppercase-hold-id.test.ts](tests/integration/uppercase-hold-id.test.ts); `waitlist-edges` | tested |
| API13 | Body over 16 KB is 413 `PAYLOAD_TOO_LARGE`; unexpected failure is 500 `INTERNAL_ERROR` with no details; gateway 502 and 504 in the same shape | SPEC §6 | Required | SPEC §6 | [error-contract.test.ts](tests/integration/error-contract.test.ts) (broken JSON, 17 KB body is 413 from the application, 2 MB body is 413 from Nginx, headers too long); [gateway-errors.test.ts](tests/integration/gateway-errors.test.ts) (405, 501, 505, bad paths); [one-api-down.test.ts](tests/resilience/one-api-down.test.ts) (gateway 503) | tested |
| API14 | Headers `X-Instance-Id`, `X-Request-Id`, `Cache-Control: no-store` | SPEC §6; B§6 | Owner | SPEC §6 | [error-contract.test.ts](tests/integration/error-contract.test.ts) (`X-Request-Id`, `Cache-Control`); `X-Instance-Id` read by T1 and T4; `error-contract` ("the work a hold creates carries the request id of the call that made it"); [error-log-once.test.ts](tests/integration/error-log-once.test.ts) (one log line per failed request) | tested |
| API15 | Swagger or OpenAPI document with examples | B§2, B§6 | Optional | SPEC §6 (`/docs`) | `error-contract` (OpenAPI 3.1 document, every path of SPEC section 6, `/docs` without a user header) | tested |

## 4. Web page

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| UI1 | Name field kept in local storage, sent as `X-User-Id`; changing it clears selection and stale data | E§5; B§8 | Required | [SPEC §8](SPEC.md#8-web-page) | `seat-map.spec.ts` "changing the name clears the old user's data"; `page-fixes.spec.ts` ("a name change stops the old user's retry"); `final-review.spec.ts` (web-6, a refused name) | tested |
| UI2 | Event name and start in the viewer's timezone, event timezone in brackets | E§5 | Required | SPEC §8 | `web-lib.test.ts` (`formatEventTime`: viewer time with the event time in brackets); `page-fixes.spec.ts` "the bracketed zone of the event time never breaks" | tested |
| UI3 | 500-seat map by section and row; free, held, booked, mine and selected look different, not by colour alone; at most 6 selected | E§5; B§8 | Required | SPEC §8 | `seat-map.spec.ts` "shows 500 seats and at most 6 can be selected", "no two seats overlap", the phone and tablet cases | tested |
| UI4 | Seat status updates within 2 seconds by polling, no overlap, pause when hidden, offline notice | E§5 | Required | SPEC §8; [docs/adr/0007-polling-for-live-updates.md](docs/adr/0007-polling-for-live-updates.md) | `seat-map.spec.ts` "a seat taken elsewhere changes within 2 seconds", "goes offline and recovers", "a stalled connection counts as offline"; `web-lib.test.ts` (the poller never overlaps) | tested |
| UI5 | Hold with live countdown, Confirm and Cancel; one new idempotency key per user action | E§5; B§8 | Required | SPEC §8 | `hold.spec.ts` ("hold, see the countdown, confirm", "the countdown follows the server, not the device", "a new click on Hold uses a new key", "a lost answer does not create a second hold") | tested |
| UI6 | A message for every error code, with a countdown after 429 | E§5 | Required | SPEC §6, §8 | `hold.spec.ts` "after a 429 the wait counts down"; `page-fixes.spec.ts` (answers 409, 429 and others on screen); `web-lib.test.ts` (error messages) | tested |
| UI7 | Waitlist join, position, cancel, and an offer notice with its own countdown | E§5 | Required | SPEC §8 | `waitlist.spec.ts` (join, position, leave; an offer with its own countdown); `page-fixes.spec.ts` (focus after Leave) | tested |
| UI8 | List of the user's confirmed bookings, with an empty state | E§5 | Required | SPEC §8 | `hold.spec.ts` ("find the seats under bookings"); `page-fixes.spec.ts` "the confirmed notice lists the seats" | tested |
| UI9 | English and Arabic switch; Arabic sets `lang="ar" dir="rtl"` on the page; seat ids stay left to right; every label translated | E§5; B§8 | Required | SPEC §8 | `arabic.spec.ts` (whole page right to left, seat ids left to right, no English label left, switching keeps state). **Not reviewed by a native speaker** | tested |
| UI10 | Keyboard access, responsive layout, stale-response guard on identity change | B§8 | Owner | SPEC §8 | `arabic.spec.ts` "the page works with the keyboard only"; `final-review.spec.ts` (focus rule, web-2); `page-fixes.spec.ts` (phone layout); `seat-map.spec.ts` (375 px) | tested |

## 5. Setup and infrastructure

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| S1 | TypeScript, NestJS, PostgreSQL, Redis, Next.js and React | E§6 | Required | [SPEC §1](SPEC.md#1-goal-and-scope), [§9](SPEC.md#9-setup-and-topology) | Review of the repository; the lockfile and the Dockerfiles | tested |
| S2 | Versioned migrations; the ORM never creates or changes tables | E§6 | Required | SPEC §9; [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) section 7 | `schema` (eleven refusals); [seed.test.ts](tests/core/seed.test.ts) (the migration refuses a non-UTF-8 database); migration applied on an empty database by the fresh-clone run ([clean-clone.txt](evidence/clean-clone.txt)) | tested |
| S3 | `docker compose up` from a fresh clone starts everything, no `.env` needed | E§6 | Required | SPEC §9; [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) | [clean-clone.txt](evidence/clean-clone.txt) (`scripts/verify-clean-clone.sh`: fresh clone, no `.env`, one command) | tested |
| S4 | Two API instances behind Nginx at port 8080; both answer | E§6 | Required | SPEC §9 | T1 and T4 assert two `X-Instance-Id` values; [one-api-down.test.ts](tests/resilience/one-api-down.test.ts) | tested |
| S5 | Two worker processes running at the same time | E§6 | Required | SPEC §9, §5 | [broker-outage.test.ts](tests/resilience/broker-outage.test.ts) (each worker has its consumers); T3 and [graceful-shutdown.test.ts](tests/resilience/graceful-shutdown.test.ts) kill and restart both; [clean-clone.txt](evidence/clean-clone.txt) (two healthy workers). Not tested: both processing messages at the same moment | tested |
| S6 | Web page at port 3000; `/api/*` rewritten to the gateway | E§6 | Required | SPEC §8, §9 | `seat-map.spec.ts` (the page loads data through `/api`); [clean-clone.txt](evidence/clean-clone.txt) (page answers 200) | tested |
| S7 | Migrations and seed run automatically; seed makes one event "Summer Concert", 20 June 2027 20:00 Asia/Amman, 500 free seats; repeatable and never resets seats | E§6 | Required | SPEC §9 | `holds-api` "is the Summer Concert at 20:00 in Amman"; [seed.test.ts](tests/core/seed.test.ts) "repeating the seed changes nothing"; [clean-clone.txt](evidence/clean-clone.txt) (500 free seats; restart keeps a booking) | tested |
| S8 | A test command and a load command that run against the started services | E§6; SPEC §9 | Required | SPEC §9 (`npm test`, `npm run load`) | `npm test`, `npm run load` and the other scripts in `package.json`; both run in the fresh clone ([clean-clone.txt](evidence/clean-clone.txt)) | tested |
| S9 | Image and package versions pinned; multi-stage, non-root images; frozen lockfile | B§9; SPEC §9 | Owner | SPEC §9, [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) | [compose-startup.test.ts](tests/unit/compose-startup.test.ts) (start-up details); Dockerfiles (multi-stage, user `node`); frozen lockfile in the images and in CI; `pnpm audit` clean after the override ([review.md](evidence/review.md)). The gateway's master process runs as root, as the Nginx image does | tested |
| S10 | Database, Redis and broker ports bound to 127.0.0.1; Nginx does not retry `POST` on another instance | SPEC §9; B§9 | Owner | SPEC §9 | Review of `compose.yaml` (the three data ports are bound to `127.0.0.1`) and of `nginx.conf` (`proxy_next_upstream off` for `POST`); [one-api-down.test.ts](tests/resilience/one-api-down.test.ts) (with one API stopped, no user gets more than one hold, so no `POST` was repeated on the other instance). No test reads the ports or the Nginx rule directly | tested |
| S11 | Restart keeps data; migration stops on non-UTF-8 database | SPEC §9; B§9 | Owner | SPEC §9; schema.sql | [clean-clone.txt](evidence/clean-clone.txt) (stop and start with volumes; the booking and 499 free seats remain); the non-UTF-8 refusal in [seed.test.ts](tests/core/seed.test.ts) | tested |

## 6. Load script

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| L1 | 1,000 simulated users start within one minute; each tries 1 to 4 random free seats; confirms if the hold succeeds | E§7 | Required | [SPEC §9](SPEC.md#9-setup-and-topology), [§10](SPEC.md#10-acceptance); [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md) | [tests/load/run.ts](tests/load/run.ts); output in [load-test-results.txt](evidence/load-test-results.txt) | tested |
| L2 | Prints seats booked, double bookings found in the database, failed requests by error code, p95, total run time | E§7 | Required | SPEC §10 | [report.ts](tests/load/report.ts), [load-report.test.ts](tests/unit/load-report.test.ts), [load-cli.test.ts](tests/unit/load-cli.test.ts); the printed report is in [load-test-results.txt](evidence/load-test-results.txt) | tested |
| L3 | Uses its own 500-seat event, repeatable, never fills the seeded event | SPEC §9 | Owner | SPEC §9 | [run.ts](tests/load/run.ts) refuses the seeded event without `--allow-seeded`; the seeded event's checksum was the same before and after the runs ([load-test-results.txt](evidence/load-test-results.txt)) | tested |
| L4 | Zero double bookings and zero invariant rows after the run | SPEC §10 | Critical | SPEC §10; [tests/invariants.sql](tests/invariants.sql) | [verify.ts](tests/load/verify.ts) and [load-verify.test.ts](tests/core/load-verify.test.ts); zero double bookings and exit 0 in every recorded run | tested |
| L5 | Real output saved in `evidence/`; p95 targets reported as measured against under 250 ms and 500 ms | B§13; SPEC §10 | Owner | SPEC §10 | [load-test-results.txt](evidence/load-test-results.txt). **Target of p95 under 500 ms: met with users arriving over a minute; missed in some runs at a 10 second window** (cause suspected, not proven). The 250 ms "normal use" target was not measured separately | tested |

## 7. Documents

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| DOC1 | DESIGN.md, at most 2 pages: preventing double booking and why; what breaks first at 50,000 seats and 200,000 people; what to monitor; one rejected approach | E§7 | Required | SPEC §12; [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md); [docs/adr/](docs/adr/) | [DESIGN.md](DESIGN.md): 958 words by `wc -w` (which also counts the bars of the table), four topics. An earlier, longer text (968 words) came to 2 pages when printed with a simple conversion to A4 with 20 mm margins and 11 pt type; the print was not repeated for this text, and it was an approximation, not the final layout of any reader | tested |
| DOC2 | README: how to run the app, tests and load script; assumptions; what was skipped and why; what next | E§7 | Required | [SPEC §11](SPEC.md#11-assumptions-and-known-limits) | [README.md](README.md); the start, the curl examples, `npm test`, the load script, stop, start, `down` and `down -v` were followed from a fresh clone ([readme-walkthrough.txt](evidence/readme-walkthrough.txt)); the resilience, browser and coverage commands were run on the development stack, not in the clone | tested |
| DOC3 | README section "Where the AI was wrong", with real mistakes, entered when found | E§7; B§14 | Required | [docs/AI_MISTAKES.md](docs/AI_MISTAKES.md) | [README.md](README.md) section "Where the AI was wrong" and [docs/AI_MISTAKES.md](docs/AI_MISTAKES.md) (each row with how it was found) | tested |
| DOC4 | This matrix, kept current; status changes only with real output in `evidence/` | B§14 | Owner | This file | This file | tested |
| DOC5 | Design documents: database, concurrency, performance, testing, architecture, RabbitMQ, infrastructure, failure scenarios, structure, ADRs | B§16 | Owner | [docs/](docs/) | [docs/](docs/); corrected in L01 and K05 to match the code | tested |

## 8. Submission

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| SUB1 | Public GitHub repository with real commit history, committed as work proceeds | E§8 | Required | [TASKS.md](TASKS.md) | Commit history; the owner publishes (L03). Not done by this task | planned |
| SUB2 | The AI coding session, as an exported log or transcript, in the repository or by link | E§8 | Required | TASKS.md | [docs/ai-session/](docs/ai-session/README.md), made by `scripts/export-ai-session.ts`; redaction tested in `tests/unit/redact.test.ts` and `tests/unit/export-ai-session.test.ts`; searched for private data (L02) | tested |
| SUB3 | Application form's last page: repository link, AI session link, load script output | E§8 | Required | TASKS.md | Owner only (L03) | planned |
| SUB4 | The 15-item completion checklist is ticked only where evidence exists | B§15 | Owner | This file | Each item maps to rows above: seed S7; keys R9 and T5; no double hold R1 and T1; confirm vs expiry R5 and T2; workers R10 and S5; waitlist R7 and T3; rate limit R8 and T4; migrations S2; live map UI3 and UI4; timezone and Arabic UI2 and UI9; compose S3 to S5; integration tests T1 to T5; load L1 and L2; DESIGN DOC1; AI session SUB2 and DOC3. The list is drafted in L03; its items are ticked only where the evidence exists | planned |

## 9. Owner-added: RabbitMQ and messaging

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| M1 | RabbitMQ is the real broker and carries the expiry and allocation work; no BullMQ or Redis queue | B§2, B§5 | Owner | SPEC §5; [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) | T2 and T3 through the worker; [poison-message.test.ts](tests/resilience/poison-message.test.ts) | tested |
| M2 | Transactional outbox: work written with the change that causes it; deterministic work keys | B§5.2 | Owner | SPEC §5; schema.sql (`outbox`); [docs/adr/0003-outbox-with-completion-marker.md](docs/adr/0003-outbox-with-completion-marker.md) | `inv` R10 checks; [transaction.test.ts](tests/core/transaction.test.ts) ("work with the same key is inserted once"); `error-contract` (the correlation id reaches the outbox row) | tested |
| M3 | Relay with short claim, `SKIP LOCKED`, lease, persistent mandatory publish with confirms; mark published only after confirm | B§5.2 | Owner | SPEC §5 | [relay.test.ts](tests/core/relay.test.ts) (claim with `SKIP LOCKED`, two relays never claim one row, marked only after the confirm); [relay-crash.test.ts](tests/resilience/relay-crash.test.ts); [broker.test.ts](tests/core/broker.test.ts) | tested |
| M4 | Consumer with manual ack after commit; `completed_at` set with the effect; duplicate delivery changes nothing (D4) | B§5.3 | Owner | SPEC §5, [§2](SPEC.md#2-decisions-that-need-the-owners-approval) | T3 duplicate test (simulated); [crash-before-ack.test.ts](tests/resilience/crash-before-ack.test.ts); [consumer.test.ts](tests/core/consumer.test.ts); [handle-delivery.test.ts](tests/core/handle-delivery.test.ts) | tested |
| M5 | Early expiry message is rescheduled, not completed | B§4.4 | Owner | SPEC §4.3, §5 | [handle-delivery.test.ts](tests/core/handle-delivery.test.ts) "an early message is rescheduled, not completed" | tested |
| M6 | Topology: direct exchange, two durable quorum queues, fan-out dead-letter exchange and queue; native delayed retry (D2); failures use `reject` with requeue, not `nack` | B§5.1; D2 | Owner | SPEC §5; [docs/adr/0004-native-delayed-retry.md](docs/adr/0004-native-delayed-retry.md) | [consumer-verdicts.test.ts](tests/core/consumer-verdicts.test.ts) (reject with requeue, never `nack`); [poison-message.test.ts](tests/resilience/poison-message.test.ts); [forbidden-code.test.ts](tests/unit/forbidden-code.test.ts) (no `.nack(` in the source) | tested |
| M7 | Reconciler re-sends stuck work with growing delay; repair finds overdue holds and gated seats without work | B§5.2 | Owner | SPEC §5 | [reconciler.test.ts](tests/core/reconciler.test.ts) (re-send, growing delay, repair, clean-up) | tested |
| M8 | Message envelope with id, type, version, correlation id; unknown type or version goes to the dead-letter queue; no user names | B§5.1 | Owner | SPEC §5 | [work-envelope.test.ts](tests/unit/work-envelope.test.ts); [consumer-verdicts.test.ts](tests/core/consumer-verdicts.test.ts) (dead-letter without requeue) | tested |
| M9 | Reconnect recreates topology and consumers; graceful shutdown drains work | B§5.3 | Owner | SPEC §5; [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) | [consumer-supervisor.test.ts](tests/core/consumer-supervisor.test.ts); [broker-outage.test.ts](tests/resilience/broker-outage.test.ts); [graceful-shutdown.test.ts](tests/resilience/graceful-shutdown.test.ts) | tested |
| M10 | Failure windows documented, each with recovery | B§5.3 | Owner | [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md) | [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md): each row names its test; rows 9, 12 (both consuming) and 17 are marked Not tested | tested |
| M11 | Handoff gate: a stranger cannot take a released seat before the waitlist (R7) | B§4.5 | Owner | SPEC §4.4; [docs/adr/0005-waitlist-handoff-gate.md](docs/adr/0005-waitlist-handoff-gate.md) | `waitlist` "a stranger cannot take a released seat before the waitlist is served"; [T3](tests/integration/t3-worker-crash.test.ts) | tested |
| M12 | Dead-letter queue contents and manual re-drive procedure | B§5.3 | Owner | [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) section 7 | Described in [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) section 7. The commands were not all run (K03, which planned to run each once, was cut) | planned |
| M13 | Clean-up of completed outbox rows and expired idempotency records | SPEC §5 | Owner | SPEC §5 | [reconciler.test.ts](tests/core/reconciler.test.ts) "clean-up removes only what is over"; [maintenance-failures.test.ts](tests/core/maintenance-failures.test.ts) | tested |
| M14 | Failure injection exists only in tests, never in a runtime route | B§5.3, B§12 | Owner | SPEC §10 | [forbidden-code.test.ts](tests/unit/forbidden-code.test.ts); T3 and the resilience tests use SIGKILL, database locks and `docker compose`, with no code in the worker for them | tested |

## 10. Owner-added: quality, structure and operations

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| Q1 | Modular monolith with separate API and worker runtimes, not separate services | B§3 | Owner | [docs/adr/0001-modular-monolith.md](docs/adr/0001-modular-monolith.md); [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) | Review; [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md); the import rules are held by the package layout and `tsc -b` | tested |
| Q2 | One event lock and one canonical seat row | B§4.2 | Owner | SPEC §4.1; [docs/adr/0002-event-lock-and-canonical-seat-row.md](docs/adr/0002-event-lock-and-canonical-seat-row.md) | T1; `schema`; [confirm-vs-expiry.test.ts](tests/core/confirm-vs-expiry.test.ts) | tested |
| Q3 | Strict TypeScript, ESLint and Prettier, no unchecked `any`, no circular imports | B§11.1 | Owner | [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) | `npm run typecheck`, `npm run lint`, `npm run format:check` (strict TypeScript, ESLint 10); run in CI and locally. Circular imports: no tool checks them | tested |
| Q4 | Structured logs with a correlation id carried through outbox, message and worker; no user names or payloads | B§11.2 | Owner | [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) section 9 | [log-redaction.test.ts](tests/unit/log-redaction.test.ts); [work-log-fields.test.ts](tests/unit/work-log-fields.test.ts); [safe-error-log.test.ts](tests/unit/safe-error-log.test.ts); [error-log-once.test.ts](tests/integration/error-log-once.test.ts); `error-contract` (a rejected 400 leaves one log line without user data) | tested |
| Q5 | Unit tests of pure rules; branch coverage of domain code measured (target 90%) | B§10, B§12 | Owner | [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) | Unit tests of the pure rules. **Branch coverage of `packages/booking-core` is 57.14% against a target of 90%: missed** ([coverage.txt](evidence/coverage.txt)) | tested |
| Q6 | Browser end-to-end tests with Playwright | B§12.2 | Optional | SPEC §9 | 87 browser tests in the saved run ([integration-tests.txt](evidence/integration-tests.txt)); more were added later (closing-fixes) | tested |
| Q7 | CI workflow running lint, typecheck, tests and build | B§11.3 | Optional | None yet | [.github/workflows/ci.yml](.github/workflows/ci.yml). Ran green on GitHub for four earlier commits ([review.md](evidence/review.md)). No browser, resilience or load step | tested |
| Q8 | Metrics, Prometheus, Grafana, OpenTelemetry in an optional profile | B§11.2 | Optional | [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) section 10 | Cut (task K03). No metrics, dashboard or alert exists | skipped |
| Q9 | Short runbook for database, Redis and broker outages and dead-letter re-drive | B§11.2 | Owner | RABBITMQ_DESIGN.md section 7 | The DLQ steps are written ([docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) section 7) and the failure behaviour is in [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md). The steps were not all run once; the database and Redis steps are not written as a runbook (K03 was cut) | planned |
| Q10 | Simulated identity is described as not authentication; local redundancy is not high availability | B§6, B§14 | Owner | SPEC §11 | [README.md](README.md) (assumptions); [SPEC.md](SPEC.md) section 11 | tested |
| Q11 | Input validation, parameterized SQL, request size limit, no secrets in the repository | B§11.1 | Owner | SPEC §6 | Part of the 400 tests in `holds-api`, `waitlist` and `error-contract`; SQL values are parameters; the 16 KB limit; credentials: only the local defaults of the Compose file are in the repository ([review.md](evidence/review.md)) | tested |
| Q12 | Performance targets stated as targets, with measurement plan | B§10 | Owner | [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md) | [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md); load runs in [load-test-results.txt](evidence/load-test-results.txt) | tested |

## 11. Decisions approved by the owner

| ID | Decision | Source | Priority | Where specified | Check | Status |
|---|---|---|---|---|---|---|
| D1 | Vitest instead of Jest | SPEC §2 | Owner | [docs/adr/0008-vitest.md](docs/adr/0008-vitest.md) | [Test-runner trial](evidence/phase0-test-runner-trial.txt); every suite runs on Vitest | tested |
| D2 | Native delayed retry instead of two retry queues | SPEC §2 | Owner | [docs/adr/0004-native-delayed-retry.md](docs/adr/0004-native-delayed-retry.md) | [poison-message.test.ts](tests/resilience/poison-message.test.ts) (delivery limit, dead letter, recovery); [consumer-verdicts.test.ts](tests/core/consumer-verdicts.test.ts) | tested |
| D3 | Replays and 422 do not use a rate-limit slot; a 429 is never stored | SPEC §2, §7.3 | Owner | [docs/adr/0006-idempotency-and-rate-limit-order.md](docs/adr/0006-idempotency-and-rate-limit-order.md) | T5 "decision D3" and "parallel copies" | tested |
| D4 | `outbox.completed_at` instead of a `processed_messages` table | SPEC §2 | Owner | [docs/adr/0003-outbox-with-completion-marker.md](docs/adr/0003-outbox-with-completion-marker.md) | T3 duplicate test; [crash-before-ack.test.ts](tests/resilience/crash-before-ack.test.ts) | tested |
| D5 | Keep Prisma, pinned to 7.10.1 | SPEC §2 | Owner | [docs/adr/0009-prisma-version.md](docs/adr/0009-prisma-version.md) | Prisma 7.10.1 is installed and used by the database package; `pnpm audit` clean after the `effect` override ([review.md](evidence/review.md)) | tested |

Optional tooling choices (skills, observability profile) are in [docs/adr/0010-optional-tooling.md](docs/adr/0010-optional-tooling.md).

## 12. Where the brief and SPEC.md differ

SPEC.md is followed in each case.

| Topic | Brief | SPEC.md |
|---|---|---|
| Test runner | Jest | Vitest (D1) |
| Retry path | `holds.retry` and `waitlist.retry` queues | Native delayed retry on the work queues (D2) |
| Duplicate-message record | `processed_messages` table | `outbox.completed_at` (D4) |
| Tables | `sections`, `seat_allocations`, `processed_messages`, `release_work` | None of them; `seats` holds the owner and the state |
| `/health` | Requires the user header | Answers without it |
| Test commands | `pnpm test:integration`, `pnpm load` | `npm test`, `npm run load` |
| Prisma | Recommended baseline | Kept, pinned to 7.10.1 (D5) |

## Evidence used in this file

Most files state their command, date, machine and the code they ran on. Some lack one of these (for example `coverage.txt` names no commit, and `i01-resilience.txt` has no date, machine or commit); the list is in the Evidence section of the [README](README.md). Counts are those the files show; they grow as tests are added.

| File | What it contains | Counts shown |
|---|---|---|
| [evidence/integration-tests.txt](evidence/integration-tests.txt) | `npm test --reporter=verbose` and `npm run test:e2e`, on the code of the review task (K02) | 55 files, 376 tests; 87 browser tests |
| [evidence/clean-clone.txt](evidence/clean-clone.txt) | `scripts/verify-clean-clone.sh` on the final code (K05): fresh clone, start, 500 free seats, restart, `npm test`, load | 55 files, 390 tests; one load run with 0 double bookings |
| [evidence/readme-walkthrough.txt](evidence/readme-walkthrough.txt) | The README followed in a fresh clone (L01): start, curl examples, `npm test`, load, stop and start, `down`, `down -v` | 55 files, 388 tests; one load run with 0 double bookings |
| [evidence/resilience-tests.txt](evidence/resilience-tests.txt) | `npm run test:resilience`: the first run (I02) and the K02 run in two batches | I02: 10 files, 21 tests. K02: 12 files, 23 tests (5 files with 9 tests, and 7 files with 14) |
| [evidence/i01-resilience.txt](evidence/i01-resilience.txt) | The failure-window tests of I01 and what they do not show | |
| [evidence/load-test-results.txt](evidence/load-test-results.txt) | Load runs, samples during one run, query plans, diagnosis of the slow runs | 1,000 users per run; 0 double bookings in every run |
| [evidence/coverage.txt](evidence/coverage.txt) | `npm run coverage` | 57.14% of branches (64 of 112); target 90% missed |
| [evidence/review.md](evidence/review.md) | The AI review of the final code: method, 13 service findings, 7 web findings, what withstood | |
| `evidence/phase0-*.txt` | Early checks before any code (not evidence for the application) | |

More browser tests were added after that saved run (task K04); `npx playwright test --config tests/e2e/playwright.config.ts --list` showed 93 then, and the run of K05 passed all 93. The new page design of 2026-12-16 ([docs/UI_DESIGN.md](docs/UI_DESIGN.md)) brought it to 100, all passed. That later run was not saved as an evidence file.
