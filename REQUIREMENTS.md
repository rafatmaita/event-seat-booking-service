# Requirements traceability

Every requirement, where it is specified, and what will prove it. **Nothing is verified.** No application code exists. Status has only two values:

- **planned**: no test or check is written yet.
- **test written, not run against the app**: a test file exists in [tests/](tests/). It has never been run against the application, because the application does not exist. Where the proving-test column says "partial", only the named parts have a test.

[evidence/](evidence/) holds three Phase 0 files: a [model of the design](evidence/phase0-design-probe.txt), a [run of the tests against a throwaway stand-in](evidence/phase0-test-selfcheck.txt) (explained in [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) section 4) and a [test-runner trial](evidence/phase0-test-runner-trial.txt). None is the application, and none is a proving test here.

**Sources.** E§n is the employer's task, section n. B§n is the owner's engineering brief, section n. D1 to D5 are the decisions in [SPEC.md](SPEC.md) section 2. Where the brief and SPEC.md differ, SPEC.md wins; the differences are listed at the end. **Priority.** Critical: checked first by the employer, and done before anything else (R1, R5, R7, R8, R10, T1 to T5). Required: stated by the employer. Owner: added by the owner and required. Optional: dropped before any Critical item.

Test links use short names: files in [tests/integration/](tests/integration/) and [tests/unit/](tests/unit/); `inv` is [tests/invariants.sql](tests/invariants.sql); `schema` is [schema.test.ts](tests/integration/schema.test.ts); `holds-api` is [holds-api.test.ts](tests/integration/holds-api.test.ts); `waitlist` is [waitlist.test.ts](tests/integration/waitlist.test.ts).

## 1. Rules R1 to R10

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| R1 | A seat belongs to at most one active hold or booking at any moment | E§3 | Critical | [SPEC §4.2](SPEC.md#42-the-database-refuses-bad-states-on-its-own); [schema.sql](docs/schema.sql); [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) | [T1](tests/integration/t1-same-seat.test.ts); `schema` (R1 rows); `inv` R1 checks | test written, not run against the app |
| R2 | At most one active hold per user per event | E§3 | Required | SPEC §4.2; schema.sql (`holds_one_active_per_user`) | `holds-api` "one active hold per user"; [T4](tests/integration/t4-rate-limit.test.ts) parallel; `schema` R2; `inv` R2 | test written, not run against the app |
| R3 | A hold is all or nothing; 409 lists every unavailable seat | E§3 | Required | [SPEC §4.3](SPEC.md#43-operations), [§6](SPEC.md#6-http-api) | `holds-api` "all or nothing" | test written, not run against the app |
| R4 | A hold expires exactly 10 minutes after creation, by the database clock | E§3 | Required | SPEC §4.1, §4.2; schema.sql (`hold_lasts_ten_minutes`) | `holds-api` "lasts exactly 10 minutes"; `schema` R4 | test written, not run against the app |
| R5 | Confirm succeeds only if active and before expiry; confirm vs expiry has one consistent winner | E§3 | Critical | SPEC §4.1, §4.3; [docs/CONCURRENCY_AND_CONSISTENCY.md](docs/CONCURRENCY_AND_CONSISTENCY.md) | [T2](tests/integration/t2-confirm-vs-expiry.test.ts); `holds-api` confirm vs cancel; `schema` R5; `inv` R5 | test written, not run against the app |
| R6 | A user can cancel their own active hold; seats are released at once | E§3 | Required | SPEC §4.3, [§4.4](SPEC.md#44-why-the-handoff-gate-exists) | `holds-api` "cancel releases at once"; `waitlist` "nobody waiting" | test written, not run against the app |
| R7 | Released seats go to the first fitting waiting entry, adjacent seats preferred, one offer per entry, one entry per seat; otherwise back on sale | E§3 | Critical | SPEC §4.3, §4.4; [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | `waitlist` (all R7 tests); [allocation.test.ts](tests/unit/allocation.test.ts); [T3](tests/integration/t3-worker-crash.test.ts); `inv` R7 | test written, not run against the app |
| R8 | At most 10 hold requests per user per minute across all instances; 429 with `Retry-After` | E§3 | Critical | [SPEC §7.2](SPEC.md#72-rate-limit-r8), [§7.3](SPEC.md#73-order-of-checks-on-post-holds-and-the-r8r9-conflict-d3) | T4 (3 tests); [T5](tests/integration/t5-idempotency.test.ts) D3 and shared-slot tests. Partial: window reset, exact `Retry-After` and Redis outage have no test | test written, not run against the app |
| R9 | Idempotency-Key on hold and confirm: same key returns the first response for 24 hours; different body 422 | E§3 | Required | [SPEC §7.1](SPEC.md#71-idempotency-r9), §7.3 | T5 (8 tests); [request-rules.test.ts](tests/unit/request-rules.test.ts). Partial: 24-hour expiry, other target or operation, two users have no test | test written, not run against the app |
| R10 | Two or more workers; each expiry and offer happens exactly once, even through a crash | E§3 | Critical | [SPEC §5](SPEC.md#5-background-work-r10); [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md); [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md) | T3 (2 tests); T2 through the worker; `inv` R10. Partial: no real kill between commit and ack | test written, not run against the app |

## 2. Tests T1 to T5

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| T1 | 200 users, one seat, both instances: one 201, 199 × 409 | E§7 | Critical | [SPEC §10](SPEC.md#10-acceptance); [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) | [t1-same-seat.test.ts](tests/integration/t1-same-seat.test.ts) | test written, not run against the app |
| T2 | 50 confirm and expiry races through the real worker, each ending booked or released | E§7 | Critical | SPEC §10 | [t2-confirm-vs-expiry.test.ts](tests/integration/t2-confirm-vs-expiry.test.ts) (3 tests) | test written, not run against the app |
| T3 | A worker killed in the middle of allocation: no seat or entry offered twice, work completes after restart | E§7 | Critical | SPEC §10 | [t3-worker-crash.test.ts](tests/integration/t3-worker-crash.test.ts) (2 tests; the second simulates redelivery) | test written, not run against the app |
| T4 | 15 requests from one user across both instances: 10 pass the limiter, 5 get 429 | E§7 | Critical | SPEC §10 | [t4-rate-limit.test.ts](tests/integration/t4-rate-limit.test.ts) (3 tests) | test written, not run against the app |
| T5 | Same key twice, and in parallel: one hold, identical status and body | E§7 | Critical | SPEC §10 | [t5-idempotency.test.ts](tests/integration/t5-idempotency.test.ts) (8 tests) | test written, not run against the app |
| T-INV | `tests/invariants.sql` returns zero rows after every test and load run | SPEC §10 | Critical | SPEC §4.2 | `expectNoViolations` in the integration tests; the load script (not written) | test written, not run against the app |

## 3. API

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| API1 | `GET /events/:eventId` returns id, name, UTC start, timezone, sections; 404 `EVENT_NOT_FOUND` | E§4 | Required | [SPEC §6](SPEC.md#6-http-api) | `holds-api` "seeded event". Partial: no 404 test | test written, not run against the app |
| API2 | `GET /events/:eventId/seats` returns 500 items with `free`, `held`, `booked`, `mine`; pending seats never shown free | E§4 | Required | SPEC §6, [§4.5](SPEC.md#45-what-users-see-while-work-is-pending) | `holds-api` "seeded event", "contract shape". Seat order is tested (K02); no overdue-hold test | test written, not run against the app |
| API3 | `POST /events/:eventId/holds` with 201, 400, 409 (two codes), 422, 429, 503 | E§4 | Required | SPEC §6 | `holds-api` (creating a hold); T1, T4, T5. Partial: no 503 test | test written, not run against the app |
| API4 | `POST /holds/:holdId/confirm` with 200, 404, 409 (two codes), 422 | E§4 | Required | SPEC §6 | `holds-api` (confirming); T2; T5. Partial: no 422 test on confirm | test written, not run against the app |
| API5 | `DELETE /holds/:holdId` returns 204 empty, 404 or 409 | E§4 | Required | SPEC §6 | `holds-api` (cancel) | test written, not run against the app |
| API6 | `POST /events/:eventId/waitlist` with 201, 400, 409 `ALREADY_ON_WAITLIST` | E§4 | Required | SPEC §6 | `waitlist` (endpoints) | test written, not run against the app |
| API7 | `DELETE /waitlist/:entryId` returns 204; own repeat is a no-op; other's or unknown is 404 | E§4 | Required | SPEC §6 | `waitlist` "leaving is safe to repeat" | test written, not run against the app |
| API8 | `GET /me` returns active hold, bookings, waitlist with positions | E§4 | Required | SPEC §6 | `holds-api`; `waitlist` offers. Partial: bookings list shape only in confirm test | test written, not run against the app |
| API9 | `GET /health` returns 200 with database and Redis status, also without the user header | E§4; SPEC §6 | Required | SPEC §6 | `holds-api` "health reports both connections" | test written, not run against the app |
| API10 | Error envelope `{error: {code, message}}`; `unavailable` in two places | E§4; SPEC §6 | Required | SPEC §6 | `holds-api` "all or nothing". Partial: other codes not checked for shape | test written, not run against the app |
| API11 | Identity: `X-User-Id` required, 1 to 50 characters, UTF-8 first then latin1, counted in characters | E§2; SPEC §6 | Required | SPEC §6 | `holds-api` (identity); [request-rules.test.ts](tests/unit/request-rules.test.ts) | test written, not run against the app |
| API12 | Malformed UUID in a path is 404; other users' ids are 404 | SPEC §6; E§4 | Required | SPEC §6 | `holds-api` "same 404" | test written, not run against the app |
| API13 | Body over 16 KB is 413 `PAYLOAD_TOO_LARGE`; unexpected failure is 500 `INTERNAL_ERROR` with no details; gateway 502 and 504 in the same shape | SPEC §6 | Required | SPEC §6 | None yet | planned |
| API14 | Headers `X-Instance-Id`, `X-Request-Id`, `Cache-Control: no-store` | SPEC §6; B§6 | Owner | SPEC §6 | `X-Instance-Id` read by T1 and T4. Others: none | planned |
| API15 | Swagger or OpenAPI document with examples | B§2, B§6 | Optional | SPEC §6 (`/docs`) | None yet | planned |

## 4. Web page

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| UI1 | Name field kept in local storage, sent as `X-User-Id`; changing it clears selection and stale data | E§5; B§8 | Required | [SPEC §8](SPEC.md#8-web-page) | Browser test (not written) | planned |
| UI2 | Event name and start in the viewer's timezone, event timezone in brackets | E§5 | Required | SPEC §8 | Unit test of the formatter and browser test (not written) | planned |
| UI3 | 500-seat map by section and row; free, held, booked, mine and selected look different, not by colour alone; at most 6 selected | E§5; B§8 | Required | SPEC §8 | Browser test (not written) | planned |
| UI4 | Seat status updates within 2 seconds by polling, no overlap, pause when hidden, offline notice | E§5 | Required | SPEC §8; [docs/adr/0007-polling-for-live-updates.md](docs/adr/0007-polling-for-live-updates.md) | Browser test measuring freshness (not written) | planned |
| UI5 | Hold with live countdown, Confirm and Cancel; one new idempotency key per user action | E§5; B§8 | Required | SPEC §8 | Browser test (not written) | planned |
| UI6 | A message for every error code, with a countdown after 429 | E§5 | Required | SPEC §6, §8 | Browser test (not written) | planned |
| UI7 | Waitlist join, position, cancel, and an offer notice with its own countdown | E§5 | Required | SPEC §8 | Browser test (not written). The API side is covered by `waitlist` | planned |
| UI8 | List of the user's confirmed bookings, with an empty state | E§5 | Required | SPEC §8 | Browser test (not written) | planned |
| UI9 | English and Arabic switch; Arabic sets `lang="ar" dir="rtl"` on the page; seat ids stay left to right; every label translated | E§5; B§8 | Required | SPEC §8 | Browser test (not written) | planned |
| UI10 | Keyboard access, responsive layout, stale-response guard on identity change | B§8 | Owner | SPEC §8 | Browser test (not written) | planned |

## 5. Setup and infrastructure

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| S1 | TypeScript, NestJS, PostgreSQL, Redis, Next.js and React | E§6 | Required | [SPEC §1](SPEC.md#1-goal-and-scope), [§9](SPEC.md#9-setup-and-topology) | Review of the repository | planned |
| S2 | Versioned migrations; the ORM never creates or changes tables | E§6 | Required | SPEC §9; [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) section 7 | Migration applied on a fresh database (not written). Direct refusals: `schema` | test written, not run against the app |
| S3 | `docker compose up` from a fresh clone starts everything, no `.env` needed | E§6 | Required | SPEC §9; [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) | Fresh-clone run (not written) | planned |
| S4 | Two API instances behind Nginx at port 8080; both answer | E§6 | Required | SPEC §9 | T1 and T4 assert two `X-Instance-Id` values | test written, not run against the app |
| S5 | Two worker processes running at the same time | E§6 | Required | SPEC §9, §5 | T3 kills and restarts both; no test shows both consuming | test written, not run against the app |
| S6 | Web page at port 3000; `/api/*` rewritten to the gateway | E§6 | Required | SPEC §8, §9 | Browser test (not written) | planned |
| S7 | Migrations and seed run automatically; seed makes one event "Summer Concert", 20 June 2027 20:00 Asia/Amman, 500 free seats; repeatable and never resets seats | E§6 | Required | SPEC §9 | `holds-api` "seeded event". Partial: repeat seed and restart not tested | test written, not run against the app |
| S8 | A test command and a load command that run against the started services | E§6; SPEC §9 | Required | SPEC §9 (`npm test`, `npm run load`) | None yet; no `package.json` | planned |
| S9 | Image and package versions pinned; multi-stage, non-root images; frozen lockfile | B§9; SPEC §9 | Owner | SPEC §9, [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) | Build and review (not written) | planned |
| S10 | Database, Redis and broker ports bound to 127.0.0.1; Nginx does not retry `POST` on another instance | SPEC §9; B§9 | Owner | SPEC §9 | Compose review; a gateway test (not written) | planned |
| S11 | Restart keeps data; migration stops on non-UTF-8 database | SPEC §9; B§9 | Owner | SPEC §9; schema.sql | Restart check (not written) | planned |

## 6. Load script

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| L1 | 1,000 simulated users start within one minute; each tries 1 to 4 random free seats; confirms if the hold succeeds | E§7 | Required | [SPEC §9](SPEC.md#9-setup-and-topology), [§10](SPEC.md#10-acceptance); [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md) | None yet | planned |
| L2 | Prints seats booked, double bookings found in the database, failed requests by error code, p95, total run time | E§7 | Required | SPEC §10 | None yet | planned |
| L3 | Uses its own 500-seat event, repeatable, never fills the seeded event | SPEC §9 | Owner | SPEC §9 | None yet | planned |
| L4 | Zero double bookings and zero invariant rows after the run | SPEC §10 | Critical | SPEC §10; [tests/invariants.sql](tests/invariants.sql) | None yet | planned |
| L5 | Real output saved in `evidence/`; p95 targets reported as measured against under 250 ms and 500 ms | B§13; SPEC §10 | Owner | SPEC §10 | None yet | planned |

## 7. Documents

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| DOC1 | DESIGN.md, at most 2 pages: preventing double booking and why; what breaks first at 50,000 seats and 200,000 people; what to monitor; one rejected approach | E§7 | Required | SPEC §12; [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md); [docs/adr/](docs/adr/) | Page count check (file not written yet) | planned |
| DOC2 | README: how to run the app, tests and load script; assumptions; what was skipped and why; what next | E§7 | Required | [SPEC §11](SPEC.md#11-assumptions-and-known-limits) | Review (file not written yet) | planned |
| DOC3 | README section "Where the AI was wrong", with real mistakes, entered when found | E§7; B§14 | Required | [docs/AI_MISTAKES.md](docs/AI_MISTAKES.md) | Each entry names how it was found | planned |
| DOC4 | This matrix, kept current; status changes only with real output in `evidence/` | B§14 | Owner | This file | Review | planned |
| DOC5 | Design documents: database, concurrency, performance, testing, architecture, RabbitMQ, infrastructure, failure scenarios, structure, ADRs | B§16 | Owner | [docs/](docs/) | Review | planned |

## 8. Submission

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| SUB1 | Public GitHub repository with real commit history, committed as work proceeds | E§8 | Required | [TASKS.md](TASKS.md) | Commit history review | planned |
| SUB2 | The AI coding session, as an exported log or transcript, in the repository or by link | E§8 | Required | TASKS.md | Review of the export | planned |
| SUB3 | Application form's last page: repository link, AI session link, load script output | E§8 | Required | TASKS.md | Output from L2 pasted | planned |
| SUB4 | The 15-item completion checklist is ticked only where evidence exists | B§15 | Owner | This file | Each item maps to rows above: seed S7; keys R9 and T5; no double hold R1 and T1; confirm vs expiry R5 and T2; workers R10 and S5; waitlist R7 and T3; rate limit R8 and T4; migrations S2; live map UI3 and UI4; timezone and Arabic UI2 and UI9; compose S3 to S5; integration tests T1 to T5; load L1 and L2; DESIGN DOC1; AI session SUB2 and DOC3 | planned |

## 9. Owner-added: RabbitMQ and messaging

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| M1 | RabbitMQ is the real broker and carries the expiry and allocation work; no BullMQ or Redis queue | B§2, B§5 | Owner | SPEC §5; [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) | T2 and T3 through the worker | test written, not run against the app |
| M2 | Transactional outbox: work written with the change that causes it; deterministic work keys | B§5.2 | Owner | SPEC §5; schema.sql (`outbox`); [docs/adr/0003-outbox-with-completion-marker.md](docs/adr/0003-outbox-with-completion-marker.md) | `inv` R10 checks | test written, not run against the app |
| M3 | Relay with short claim, `SKIP LOCKED`, lease, persistent mandatory publish with confirms; mark published only after confirm | B§5.2 | Owner | SPEC §5 | None yet | planned |
| M4 | Consumer with manual ack after commit; `completed_at` set with the effect; duplicate delivery changes nothing (D4) | B§5.3 | Owner | SPEC §5, [§2](SPEC.md#2-decisions-that-need-the-owners-approval) | T3 duplicate test (simulated). Partial: looks after one second, so a duplicate that fails its retries later is not seen; planned in I01 | test written, not run against the app |
| M5 | Early expiry message is rescheduled, not completed | B§4.4 | Owner | SPEC §4.3, §5 | None yet | planned |
| M6 | Topology: direct exchange, two durable quorum queues, fan-out dead-letter exchange and queue; native delayed retry (D2); failures use `reject` with requeue, not `nack` | B§5.1; D2 | Owner | SPEC §5; [docs/adr/0004-native-delayed-retry.md](docs/adr/0004-native-delayed-retry.md) | None yet | planned |
| M7 | Reconciler re-sends stuck work with growing delay; repair finds overdue holds and gated seats without work | B§5.2 | Owner | SPEC §5 | `inv` R10 checks only. No test of the loops | planned |
| M8 | Message envelope with id, type, version, correlation id; unknown type or version goes to the dead-letter queue; no user names | B§5.1 | Owner | SPEC §5 | None yet | planned |
| M9 | Reconnect recreates topology and consumers; graceful shutdown drains work | B§5.3 | Owner | SPEC §5; [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) | None yet | planned |
| M10 | Failure windows documented, each with recovery | B§5.3 | Owner | [docs/FAILURE_SCENARIOS.md](docs/FAILURE_SCENARIOS.md) | Only T3 covers any window with a test | planned |
| M11 | Handoff gate: a stranger cannot take a released seat before the waitlist (R7) | B§4.5 | Owner | SPEC §4.4; [docs/adr/0005-waitlist-handoff-gate.md](docs/adr/0005-waitlist-handoff-gate.md) | `waitlist` "a stranger cannot take a released seat" | test written, not run against the app |
| M12 | Dead-letter queue contents and manual re-drive procedure | B§5.3 | Owner | [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) section 7 | None yet | planned |
| M13 | Clean-up of completed outbox rows and expired idempotency records | SPEC §5 | Owner | SPEC §5 | None yet | planned |
| M14 | Failure injection exists only in tests, never in a runtime route | B§5.3, B§12 | Owner | SPEC §10 | Review. T3 uses a database lock and SIGKILL, with no code in the worker | test written, not run against the app |

## 10. Owner-added: quality, structure and operations

| ID | Requirement | Source | Priority | Where specified | Proving test or check | Status |
|---|---|---|---|---|---|---|
| Q1 | Modular monolith with separate API and worker runtimes, not separate services | B§3 | Owner | [docs/adr/0001-modular-monolith.md](docs/adr/0001-modular-monolith.md); [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) | Review | planned |
| Q2 | One event lock and one canonical seat row | B§4.2 | Owner | SPEC §4.1; [docs/adr/0002-event-lock-and-canonical-seat-row.md](docs/adr/0002-event-lock-and-canonical-seat-row.md) | T1; `schema` | test written, not run against the app |
| Q3 | Strict TypeScript, ESLint and Prettier, no unchecked `any`, no circular imports | B§11.1 | Owner | [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) | Lint and typecheck output (not written) | planned |
| Q4 | Structured logs with a correlation id carried through outbox, message and worker; no user names or payloads | B§11.2 | Owner | [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) section 9 | None yet | planned |
| Q5 | Unit tests of pure rules; branch coverage of domain code measured (target 90%) | B§10, B§12 | Owner | [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) | 12 unit tests exist; no coverage run | test written, not run against the app |
| Q6 | Browser end-to-end tests with Playwright | B§12.2 | Optional | SPEC §9 | None yet | planned |
| Q7 | CI workflow running lint, typecheck, tests and build | B§11.3 | Optional | None yet | None yet | planned |
| Q8 | Metrics, Prometheus, Grafana, OpenTelemetry in an optional profile | B§11.2 | Optional | [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) section 10 | None yet | planned |
| Q9 | Short runbook for database, Redis and broker outages and dead-letter re-drive | B§11.2 | Owner | RABBITMQ_DESIGN.md section 7 | None yet | planned |
| Q10 | Simulated identity is described as not authentication; local redundancy is not high availability | B§6, B§14 | Owner | SPEC §11 | Review of README | planned |
| Q11 | Input validation, parameterized SQL, request size limit, no secrets in the repository | B§11.1 | Owner | SPEC §6 | Review; part of the 400 tests in `holds-api` and `waitlist` | test written, not run against the app |
| Q12 | Performance targets stated as targets, with measurement plan | B§10 | Owner | [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md) | Load run (not written) | planned |

## 11. Decisions approved by the owner

| ID | Decision | Source | Priority | Where specified | Check | Status |
|---|---|---|---|---|---|---|
| D1 | Vitest instead of Jest | SPEC §2 | Owner | [docs/adr/0008-vitest.md](docs/adr/0008-vitest.md) | [Test-runner trial](evidence/phase0-test-runner-trial.txt) | planned |
| D2 | Native delayed retry instead of two retry queues | SPEC §2 | Owner | [docs/adr/0004-native-delayed-retry.md](docs/adr/0004-native-delayed-retry.md) | None yet | planned |
| D3 | Replays and 422 do not use a rate-limit slot; a 429 is never stored | SPEC §2, §7.3 | Owner | [docs/adr/0006-idempotency-and-rate-limit-order.md](docs/adr/0006-idempotency-and-rate-limit-order.md) | T5 "decision D3" and "parallel copies" | test written, not run against the app |
| D4 | `outbox.completed_at` instead of a `processed_messages` table | SPEC §2 | Owner | [docs/adr/0003-outbox-with-completion-marker.md](docs/adr/0003-outbox-with-completion-marker.md) | T3 duplicate test | test written, not run against the app |
| D5 | Keep Prisma, pinned to 7.10.1 | SPEC §2 | Owner | [docs/adr/0009-prisma-version.md](docs/adr/0009-prisma-version.md) | None yet | planned |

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
