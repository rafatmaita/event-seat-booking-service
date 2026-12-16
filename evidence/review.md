# Final review (K02)

This is a record of an **AI review**. No human reviewed the code for this task. Nothing here should be read as
independent human assurance.

## Method

- **Reviewers:** five read-only passes by AI reviewers that did not write the code, one per area: locking and SQL,
  messaging and recovery, API and idempotency, security and containers, web page. They read code and library sources and
  traced them. They did not change files. Their reports are kept outside the repository (local scratch, not committed);
  the findings and what withstood are summarised below.
- **Second reader:** every finding was then checked by a second AI reader, who re-traced it against the installed library
  sources and either confirmed it or corrected it. 20 findings were confirmed; all were judged minor (none lost or double-booked
  a seat). Several second readers corrected the first report (for example security-5 and security-6 below).
- **What the reviewers could not do:** they ran no test and no request against the stack, so a finding is a trace of the
  code, not an observed failure, unless the Outcome column says that a test now shows it. The reviewers did not provoke a real
  deadlock, resource alarm or unreachable host.
- **Fixes:** each finding became a test that failed first where that was practical, then a fix. "Failed first" below means
  the test was run against the code without the fix and failed; where it says "not shown", the test was written together with the
  fix and was not run without it. Findings that were not changed are listed with the reason.
- The fixes are in the commit "chore: add CI checks and fix review findings" (service findings) and in the two H05 commits
  (web findings).

## Service findings (13)

| Id | Where | What was wrong | Outcome | Test that shows it |
|---|---|---|---|---|
| locking-1 | `packages/database/src/errors.ts` | `isDeadlockError` never matched a deadlock raised through the pg adapter, which keeps the SQLSTATE in `originalCode`; it logged as warning, not error. | Fixed: `originalCode` 40P01 is matched, 40001 stays a plain conflict. | `tests/unit/database-errors.test.ts` (adapter shape, failed first); `tests/core/deadlock-error.test.ts` makes PostgreSQL raise a real deadlock and failed on the old code. |
| locking-2 | same file | `EHOSTUNREACH`, `ENETUNREACH`, `EHOSTDOWN` were not temporary, so an unreachable host answered 500, not 503. | Fixed: added to the network codes. | `tests/unit/database-errors.test.ts` (3 cases, failed first). Not seen live. |
| messaging-1 | `packages/messaging/src/broker.ts` | A RabbitMQ resource alarm (`connection.blocked`) was not noticed: `ready()` stayed true, so the relay used up leases and buffered copies. | Fixed for the publisher: `blocked`/`unblocked` are listened to, `ready()` is false while blocked. **Limit kept:** the consumers share the connection and stall during an alarm. A separate consumer connection was not added (documented in `docs/RABBITMQ_DESIGN.md`, `docs/FAILURE_SCENARIOS.md` row 18). | `tests/core/broker.test.ts` sends real `blocked`/`unblocked` frames through a proxy (failed first). No live alarm was provoked. |
| messaging-2 | `apps/worker/src/main.ts`, `heartbeat.ts` | The previous process's heartbeat file survived a restart, so a worker that had not reached the broker looked healthy at the first Docker check. | Fixed: the file is removed at start, before the broker is contacted. | `tests/unit/worker-loops.test.ts`; `tests/resilience/worker-restart-health.test.ts` failed with the call removed ("healthy" seen). |
| messaging-3, security-3 | `packages/config/src/env.ts`, `apps/worker/src/main.ts`, `.env.example`, `docs/INFRASTRUCTURE.md` | `WORKER_PREFETCH` was parsed and documented but had no effect. | Fixed by removing the setting (SPEC section 5 fixes prefetch at 3 and the pool is sized for it). | `tests/unit/config.test.ts` (no `prefetch` field; failed first). |
| api-1 | `apps/api/src/main.ts`, `infrastructure/nginx/nginx.conf` | Node's header limits differ from Nginx's, so some requests got an empty 431 or 400 from Node, not the JSON error. | Fixed: a `clientError` handler answers the standard JSON 400 (`apps/api/src/http/client-error.ts`). The limits were not aligned. | `tests/unit/client-error.test.ts`; `tests/integration/error-contract.test.ts` (three 7,000-character headers; failed first); `tests/integration/gateway-errors.test.ts` (control character; passes, but not shown to fail on the old code). Who refused it was checked in K04: a raw request with a control character in a header, sent through the gateway, was answered by the API (status 400, JSON body, header `X-Instance-Id: api-1`) and the API logged one line with the same request id. |
| api-2 | `infrastructure/nginx/nginx.conf`, `packages/database`, `apps/api/src/holds` | The waits of one request add up (pool wait, `maxWait`, key lock, event lock) and can pass Nginx's 20 s. A timeout there counts as a failure (`max_fails=1`) and takes a healthy instance out for 5 s. | Fixed: the API answers 503 itself at 15 s (`deadline.interceptor.ts`). The sum of the limits is explained in the code, SPEC 4.1 and `docs/INFRASTRUCTURE.md`. No automatic retry of a hold was added. `max_fails` and `proxy_next_upstream` are unchanged, because an Nginx timeout now means an instance that is really stuck. The work already started can still commit after the 503 (as before). | `tests/unit/deadline-interceptor.test.ts` (also: a failure after the 503 is logged once, at the right level); `tests/resilience/request-deadline.test.ts` holds the event lock and two key locks, sends one keyed hold to each instance so that pool wait, key lock wait and event lock wait add up to more than 20 s, and requires a 503 from the API itself (with an `X-Instance-Id`) at 15 s. While the event lock is still held, six reads of another event must all be 200, from both api-1 and api-2. With the budget at 60 s both keyed answers came from the gateway after about 20,020 ms (no `X-Instance-Id`) and the next read of another event got a gateway 503. |
| security-1 | `tests/integration/t2-confirm-vs-expiry.test.ts` | T2's final assertion could not fail, the third test's title was wrong, and the expiry guard `status !== 'active'` was never reached. | Fixed (strengthened only): both sides must win at least once; third title corrected; new deterministic tests queue a real confirm and the worker's expiry behind the event lock, in both orders, plus the confirmed-hold delivery. | `tests/core/confirm-vs-expiry.test.ts`; with the guard removed its last test failed. No product code was wrong. |
| security-2 | `infrastructure/nginx/nginx.conf` | Nginx's HTML page for 505 and for its own 500. | Fixed: both mapped to the JSON shape (500 with `INTERNAL_ERROR`); SPEC section 6 lists them. | `tests/integration/gateway-errors.test.ts` (505, failed first); `tests/unit/nginx-config.test.ts`. Nginx's own 500 cannot be provoked from outside; only its configuration line is tested. |
| security-4 | `compose.yaml`, `.env.example`, `docs/INFRASTRUCTURE.md` | `DATABASE_URL` and `AMQP_URL` were offered in `.env.example` but never read by Compose. | Fixed: both are honoured like `REDIS_URL`; `.env.example` has them as comments; the docs say an unusual password needs the encoded URL. | `tests/unit/compose-startup.test.ts` (failed first); `docker compose config` with both set shows the given values. |
| security-5 | `tests/load/report.ts`, `run.ts`, `verify.ts` | A run that booked nothing exited 0; `more_booked_seats_than_seats` could never fire. | Fixed: statuses are checked per operation (seat map 200; hold 201, 409, 429; confirm 200, 409); on an event made by the run, no confirmation or no booked seat fails; `verify` compares with the 500 seats the event was made with. The 429 on a hold stays "normal" because TASKS J01 says so, although this workload sends one hold per user. | `tests/unit/load-report.test.ts` (4 new cases, failed first); `tests/core/load-verify.test.ts` (2 new cases, written with the fix). |
| security-6 | `tests/integration/holds-api.test.ts` | The seat order (section, row, number) was not asserted. | Fixed: the order test was added. A regression would have been caught by an e2e test too (second reader), so the gap was smaller than reported. | `tests/integration/holds-api.test.ts` ("contract order"). Not shown to fail on a broken `ORDER BY`. |

### Other points that were settled in the same commit

- `errorFields` copied `detail` of a raw database error into the log. Now only the limiter's own error keeps it
  (`tests/unit/safe-error-log.test.ts`, failed first).
- The late log line "request failed after the client left" now carries the status the client would have got
  (`tests/unit/log-redaction.test.ts`, failed first).
- The database-restart test now stops its request loops in a `finally` block; frozen-worker, relay-crash and
  crash-before-ack now check in `afterAll` that nothing reached `booking.dlq`.
- Stale comments in `error.filter.ts` and `nginx.conf` (PUT and PATCH reach the API) were corrected.
- The load script validates `--seed`, ends an unknown flag with exit code 2 (`tests/unit/load-cli.test.ts`), keeps the status
  of an answer that is not JSON, reads all counts in one REPEATABLE READ snapshot and has no `as any`.
- Wording in `evidence/load-test-results.txt` (cause measured for two slow runs and inferred for the others; which runs are
  kept as p95 lines only; "about a third" of the requests), and "every new test file" in `evidence/resilience-tests.txt`
  and `TASKS.md`. No recorded number was changed.
- **Not changed:** the unused `requestId` parameter of `describeUnexpectedError` and `describeRedisFailure`. No production code
  passes it, but existing tests (`tests/unit/safe-error-log.test.ts`, `tests/unit/hold-rate-limiter.test.ts`) assert the
  `requestId=` text, and existing tests are not edited. Reported as a conflict.

## Web findings (7), fixed before this task

All seven were confirmed by a second reader and fixed in task H05 (commits `efba376` and `4f949e1`), with the tests in
`tests/e2e/final-review.spec.ts` (most failed first on the old build, see the H05 report).

| Id | What was wrong | Outcome |
|---|---|---|
| web-1 | A poll that landed while a click was in flight erased the evidence of why a hold vanished. | Fixed: the vanished hold is remembered and explained afterwards. |
| web-2 | Keyboard focus was lost after Hold, Confirm, Cancel and Clear. | Fixed: one focus rule (`focus.ts`). |
| web-3 | The end of hold A was not explained when hold B replaced it; the panel changed under the user's finger. | Fixed: explained, and the panel is keyed by hold id. |
| web-4 | The 429 wait used the device clock. | Fixed: it uses the server-corrected clock. |
| web-5 | A leave that arrived too late kept its memory armed. | Fixed. |
| web-6 | A refused name was not announced and focus did not move. | Fixed. |
| web-7 | No security headers, and no record that this was a choice. | Fixed: frame-ancestors, nosniff, referrer policy; SPEC section 11 says there is no script CSP and why. |

## Attacks that withstood

The reviewers also tried these and found them sound (read-only traces; details in their reports):

- **Locking and SQL:** a confirm queued behind a slow lock past the deadline; equality at the deadline (consistent in every
  query); the stale snapshot before the lock; parallel requests with one key; an expired idempotency record rewritten during
  clean-up; microsecond loss (times stay text); a fast consumer against the relay's claim; deadlock cycles between relay,
  reconciler, clean-up and business transactions; the cancel/waitlist hand-off; the 409 that must commit; transaction start
  abandoned at `maxWait`; pool self-deadlock; NULL gaps in the constraints; a repeated seed.
- **Messaging:** a crash between claim and publish, between confirm and `markPublished`, after commit and before ack; a late
  `markPublished`; `basic.return` against the confirm; reconnect and a stale reopen loop; a consumer channel closing while it is
  being started; shutdown drain; unhandled rejections; poison messages; the reconciler against a completing consumer; repair.
- **API:** corrupt compressed bodies and bad percent escapes (JSON 400 through Nest's mapping); parallel requests with one key
  when one slot is left; the same key with another body, event or operation; a key reused across users; storing a 5xx, 429 or
  unreadable body; Nginx retrying a POST or DELETE; authorisation between users; names (UTF-8, code points, blank, two
  `X-User-Id` headers); input validation; the limiter's atomic script; Redis failure; leaks in error text and logs; the
  keep-alive race; OpenAPI against the real behaviour.
- **Security and containers:** the forged `X-Request-Id`; exposed ports (only the gateway and the web page are public); start
  order; a stuck worker that looks healthy; secrets and user data in logs; the T1/T4 checks that both instances answered; the
  honesty of the kill-timing tests; the load evidence arithmetic.
- **Web page:** polls overlapping a change, a stalled poll, a name change in flight, idempotency-key life cycle, double
  submit, a wrong device clock for holds, the countdown at zero, Arabic and bidirectional text, live regions, keyboard use of
  the map, injection through server text.

## Automated checks run for this task

All on the final code, locally (macOS arm64, Node 24.21.0, pnpm 12.29.0 through npx). Output is in `evidence/`.

| Check | Result |
|---|---|
| `npm run format:check`, `npm run typecheck`, `npm run build`, `npm run lint`, `npm run test:unit` in a clean copy made from `git ls-files` after `pnpm install --frozen-lockfile` (the order of the CI job) | all exit 0. Lint failed in that copy when it ran before the build (it needs the compiled packages), so the workflow runs it after the build |
| `npm test` (build, unit, core, integration) | exit 0: 55 files, 376 tests (`evidence/integration-tests.txt`) |
| `npm run test:resilience` (two batches of files) | exit 0: 12 files, 23 tests (`evidence/resilience-tests.txt`) |
| `npm run test:e2e` | exit 0: 87 passed (`evidence/integration-tests.txt`) |
| `npm run load`, three runs with the default 10 s window and three with `--window 60` | all exit 0, p95 7-8 ms and 10-11 ms, zero double bookings (`evidence/load-test-results.txt`) |
| `npm run coverage` (branch coverage of `packages/booking-core`, unit and core projects) | **57.14% (64 of 112): the 90% target is MISSED** (`evidence/coverage.txt`) |
| `pnpm audit` | K02: exit 1, **1 high** finding: `effect` 3.20.0 (ReDoS in `Schema.TemplateLiteral`, fixed in 3.22.1), reached only through `prisma` > `@prisma/config` of the pinned Prisma 7.10.1. **K04: fixed** with a pnpm override for exactly that path (`'@prisma/config>effect': 3.22.1` in `pnpm-workspace.yaml`; the lockfile now resolves `effect@3.22.1`). `pnpm audit` then reports no known vulnerabilities. `prisma generate`, `npm run build`, the Docker builds, `npm test`, the browser tests and the resilience tests passed with it, and the fresh clone run applied the migration to an empty database with it (`evidence/clean-clone.txt`). |
| Container users (`docker compose top`, `id`) | api, worker and web run as `node` (uid 1000). postgres runs as `postgres`, redis as `redis`, rabbitmq as its own user. **The gateway's master process runs as root** (its worker as `nginx`), as in the stock image; not changed. |
| Credential search over tracked files | no key, token or private key; the only passwords are the local defaults `booking:booking`, in `compose.yaml` and `.env.example` (which say they are not secrets) and as fallbacks in `packages/config/src/env.ts`, `packages/database/prisma.config.ts` and `tests/support/env.ts` |
| `.github/workflows/ci.yml` | **Ran on GitHub, all green, on four earlier commits.** Pull request 24 (commit c1d0dda, run 49739990087) and pull request 25 (commit 67b1a4d, run 49739999908): `static-and-unit` and `stack-tests` passed in both (the log step for failures was skipped, as it should be). It was written and its commands were run locally first. Later also green on the last commits of K04 (3d700f2, pull request 26) and L01 (29cbce7, pull request 27). **The commits of K05 had not run on GitHub when this was written.** Actions are pinned by full commit SHA (tags `v4.2.2` and `v4.4.0`, looked up with `git ls-remote`), `permissions: contents: read`. No browser tests in CI. |

## Closing fixes (K04), after the reviews of H05, K02 and K01

Small points found by reading the reviews again, listed in `TASKS.md` (K04). The web page fixes, the load script, the client-error handler and the compose variables have tests (`tests/e2e/closing-fixes.spec.ts`, `tests/unit/load-report.test.ts`, `tests/unit/client-error.test.ts`, `tests/unit/compose-startup.test.ts`); the clean-clone script's new failure branches and the log line in `main.ts` have none beyond the runs described here. The log line of a request that fails
after its answer is gone was reworded from "request failed after the client left" to "request failed after it was answered or the
client left", because the deadline's 503 is an answer, not a departure; the K02 text above quotes the old wording as it was then.
The control-character check, the `pnpm audit` result and the web page fixes are in the rows and text above and in `TASKS.md`.

## Final review of the whole project (K05)

Four AI readers each read the finished project from one angle (the brief against the delivered files, the core code and
its design documents, the edges of the web page and the API, and whether every claim in the documents is true). A second
AI reader then checked every finding on its own, and where the two differed the second reader's fix was used. No human
reviewed the code. The review changed nothing and ran nothing against the application. A few small shell checks were made
(a placeholder in a curl command, a failing pipeline under pipefail, a trial print of a document). The behaviour and test
changes below were run afterwards; the `diagnose()` branch and the new client-error log text were not exercised.

The findings file lists 28 findings: 23 for the code and documents on this branch, and 5 about material that is not on
this branch (they belong to a later task). Of the 23, 22 were confirmed as written and 1 (`truth12`) was half refuted: its
line 45 part was refuted and left as it is, because the K04 section says the K02 text quotes the old wording; its other part
(the passwords) was fixed. No critical problem and
no booking bug was found. Most findings are documents that said less or more than the code does.

Fixed here: the page now clears a confirm's own "service unavailable" message when the next poll shows the booking
(test `a confirm that answered 503 but committed (edge0)` in `tests/e2e/final-review.spec.ts`, failed on the old page);
two more direct writes that the database must refuse, each asserting its own constraint name; T2 with a wider timing spread;
the invariants check in three more integration files; the stale statements in `docs/CONCURRENCY_AND_CONSISTENCY.md`,
`docs/DATABASE_DESIGN.md`, two decision records, `docs/PROJECT_STRUCTURE.md`, `docs/TESTING_STRATEGY.md`, README, SPEC,
REQUIREMENTS and DESIGN; two code comments; the log text of the client-error handler; and `diagnose()` in
`scripts/verify-clean-clone.sh`. Details: `TASKS.md` (K05).

## Not checked

- No human review, penetration test or audit of the dependencies' code beyond `pnpm audit`.
- A real RabbitMQ resource alarm, a real `EHOSTUNREACH`, and Nginx's own 500 were not provoked; they are covered by a frame sent
  through a proxy, by an error built from the library's documented code, and by a configuration check.
- The consumers' stall during a resource alarm is a known limit, not tested.
- Branch coverage of the use cases that are reached only through HTTP is not measured (see `evidence/coverage.txt`).
- The workflow in `.github/workflows/ci.yml` ran on GitHub for the four commits named above, not for the commits of K05; the browser tests, the resilience tests and the load run are not part of it and were run locally only.
- The load results depend on this machine's storage: p95 over 500 ms was seen in earlier runs (header of
  `evidence/load-test-results.txt`); the six runs of this task were all under 500 ms, which does not remove those results.
