# AI error log

Real mistakes made by the AI during this task, recorded when found. Feeds the README section "Where the AI was wrong".

| # | Phase | Mistake | How it was found | Why it matters | Fix |
|---|---|---|---|---|---|
| 1 | 0 | The first T4 test sent hold, cancel, hold, cancel… through a round-robin proxy. Every hold reached the same instance, so the test could not show that the limit is shared. | The test's own assertion that both instances answered failed in the stand-in run. | T4 would have looked like proof of R8 while proving nothing about it. | A third request per loop changes the rotation; the instance assertion stays. |
| 2 | 0 | The first schema draft had no check on database encoding. | The test with a 50-character Arabic name was rejected by a length check in a non-UTF-8 test database. | `char_length()` would count bytes, so valid Arabic names could be refused. | The migration stops unless `server_encoding` is UTF8. |
| 3 | 0 | The probe script's helper that ages a hold used one parameter as both `uuid` and `text`. | PostgreSQL rejected it and four checks failed. | Harness only; the design was not affected. | Explicit casts, and the same in `tests/support/db.ts`. |
| 4 | 0 | The waitlist rule skipped anyone with an "active" hold, including a hold that was overdue but not yet processed. A later person got the seat. | An independent review reproduced it on PostgreSQL. All my own checks had passed. | Breaks R7's order, and no final-state check can see it. | Allocation releases those overdue holds first; new test and control case. |
| 5 | 0 | Two identical parallel requests, when one slot was left, could get 201 and 429. | Design review, then a new test that failed. | Breaks R9 exactly when a client retries. | The limiter entry is derived from the idempotency key. |
| 6 | 0 | No database timeouts. A frozen worker holding the event lock would block every buyer. | Design review, reproduced by pausing a process (output not kept in `evidence/`). | One stuck process stops all sales. | Idle-transaction, lock and statement timeouts. |
| 7 | 0 | Decoding user names with replacement characters would turn `José` and `Josè` into the same user. | Design review, reproduced (output not kept in `evidence/`). | One person could confirm another's hold. | Strict UTF-8, otherwise latin1; new test. |
| 8 | 0 | The page section of the spec left out the required list of bookings. | Design review against the employer's text. | A required feature would have been missed. | Added. |
| 9 | 0 | A waitlist test returned early, without asserting anything, when a worker was faster than the test. | Review of the test suite by a second agent. | It could report a pass while checking nothing, on the very rule that mistake 4 had broken. | The delay is set in the same statement that makes the hold overdue. The test now fails every time when the rule is broken on purpose. |
| 10 | 0 | The duplicate-message test only waited for the queue to become empty. A message rejected to the dead-letter queue leaves the queue too. | Same review. | A consumer that fails on every duplicate would have passed. | First fix: check that the dead-letter queue did not grow. A final review showed this was too early to see a message that is still being retried, and that I had removed the slower planned test. Now T3 also checks `last_error`, and the slower test is back in task I01. Neither has run yet. |
| 11 | 0 | The spec said "no lock cycle exists" with a reason that was not enough: a relay statement that marks many rows can deadlock with a business transaction. | Writing the full deadlock argument. | A rare deadlock under load, hard to find later. | Two explicit rules in SPEC §4.1. |
| 12 | 0 | Prefetch 5 on two queues allows 10 transactions in a worker with 8 database connections. | Cross-check of two design documents that disagreed. | Busy consumers could starve the relay and reconciler. | Prefetch 3 per queue. The reviewer suggested one shared limit instead, but RabbitMQ's documentation says quorum queues do not support it. |
| 13 | 0 | The task plan had steps that could not pass: a build of packages without source files, a test that needed an endpoint built one task later, and a clone check before the load script existed. | Cross-check of the plan, step by step. | Work would have stopped at the first task, or a test would have been weakened to get past it. | Order, dependencies and expected results corrected. |
| 14 | 0 | The spec said a check was "tested", but its output had not been saved. | Cross-check of claims against `evidence/`. | A claim nobody can verify. | Run again and saved in `evidence/phase0-test-runner-trial.txt`. |

Near misses, caught by checking first:

- npm's `latest` tag for `prisma` is a release candidate (8.0.0-rc.43). Installing without a pin would have used it.
- TypeScript `latest` (7.0.2) is outside the range that `@nestjs/swagger`, `ts-jest` and `typescript-eslint` accept.
- NestJS 12 is ESM-only and fails under a default Jest setup.
