# Evidence index

What each file in this folder shows, how it was produced, on which commit and date, and what it does not show.

How to read the "Commit" column: it gives the commit that last changed the file (from `git log --follow`) and, where the
file itself names the commit it was run on, that commit. A file is a saved record of one run on one machine (a laptop with
an M5 chip, macOS arm64, Docker Desktop, Node 24.21.0). It shows that the run happened and what it printed. It is not a
promise that the same numbers come out on another machine. All dates are 2026-12-15 or 2026-12-16; a clock time marked
"local" is UTC+03:00.

Everything here was produced by AI agents working for the owner, and was checked by AI reviewers. No human has reviewed it.
The status words in TASKS.md and REQUIREMENTS.md follow that rule: nothing is `verified`.

## Design and test-suite checks before the code existed (Phase 0)

| File | Shows | Produced by | Commit, date | Does not show |
|---|---|---|---|---|
| `phase0-design-probe.txt` | The proposed schema, `tests/invariants.sql` and a throwaway JavaScript model of the transaction protocol applied on a real PostgreSQL 18.7 (embedded-postgres), with control cases that must fail. | Its header: a run against embedded-postgres, after the design review of 2026-12-15 (18:41 local). | last `55e3323`, first `ad400f9`, 2026-12-15 | Anything about T1-T5. No RabbitMQ, Redis, NestJS or Docker took part. |
| `phase0-test-selfcheck.txt` | That the starting tests can pass, and that they fail when the behaviour is broken on purpose (broken variants listed in the file), run against a throwaway stand-in server. | Its header: a stand-in HTTP server posing as two instances, real PostgreSQL, a fake `docker` command. | last `60fb2a8`, first `ad400f9`, 2026-12-15 | Evidence for T1-T5 (the file says so). The real application did not exist. |
| `phase0-test-runner-trial.txt` | That Vitest 5.1.2 can load a NestJS 12.7.0 module, and what Jest would have needed (decision D1). | A throwaway project, run on 2026-12-15 (its header). | `60fb2a8`, 2026-12-15 | Anything about this application. Local paths and one warning were removed by hand, as its header says. |

## Test runs on the built service

| File | Shows | Produced by | Commit, date | Does not show |
|---|---|---|---|---|
| `f02-npm-test.txt` | `npm test` (39 files, 225 tests) and three runs of T3 on the waitlist work, all passing. | Its header: run on commit `fbeff25` with a clean tree and a rebuilt Compose stack. | last `25e8fa6`, first `e79a373`, 2026-12-15 | Browser tests and resilience tests (not yet written then). The numbers are of that day's code, not the final code; `integration-tests.txt` replaces it for the final code. |
| `integration-tests.txt` | `npm test` (unit, core, integration; 55 files, 376 tests) with every test named, T1 to T5 included, and the Playwright suite (87 tests) on the final code of K02, all passing. | Its header: verbose runs after `docker compose up -d --build --wait`, local paths removed, 2026-12-16 about 06:00 UTC. | last `f59a7dd`, first `492169b`, 2026-12-16 | Code that changed after K02 (K04 and K05 changed code and tests; `clean-clone.txt` is the later run of `npm test`, 390 tests, in a clone). Not a run on another machine. |
| `resilience-tests.txt` | `npm run test:resilience` verbose, in two runs. I02: all ten files, 21 tests, with the measured refusal, recovery and gateway wait times the tests print, and the proofs that the tests fail on broken code. K02: all 12 files, 23 tests, in two batches (5 files and 9 tests, then 7 files and 14 tests), with proofs 14 and 15 for the two new files and a correction to proof 14. | Its headers: I02 was run once after the integration and browser runs on the rebuilt stack, 2026-12-16; K02 ran in two batches (05:48 and 05:53 UTC) on the final code of K02. | last `c1d0dda`, first `492169b`, 2026-12-16 | Runs of the K04 code. The I02 run names the code only as "the I02 commits". These tests stop, pause and kill containers, so they are not part of `npm test`. |
| `i01-resilience.txt` | The failure-window tests of task I01 (a relay or worker killed at chosen moments, a frozen worker holding the event lock) and the notes on what each test does and does not show. | Its header: run for real on this machine against the Compose stack of the project; includes the run of a fixed test on clean code. | last `c146e62`, first `0eba226`, 2026-12-16 | A kill that lands exactly between commit and acknowledgement: the file says it cannot be forced from outside and is not claimed. A kill after a worker received a message and before the work was completed is hit there only by chance; T3's first test (a kill while the worker waits on a seat row, before commit) covers a kill before commit deterministically, and T3's second test only publishes duplicate messages after a normal commit, so no worker dies in it. Superseded for the final code by `resilience-tests.txt`. |
| `coverage.txt` | Branch coverage of `packages/booking-core` over the unit and core projects: 57.14% (64 of 112), against a target of 90%. The target was missed, and the file says so. | Its header: `npm run coverage`, started 06:05 UTC on 2026-12-16, local paths removed, no number edited. | `f59a7dd`, 2026-12-16 | Coverage of the use cases that are reached only through HTTP (they count as not covered here). It is not a measure of test quality. |

## Whole-project checks

| File | Shows | Produced by | Commit, date | Does not show |
|---|---|---|---|---|
| `clean-clone.txt` | The saved output of `bash scripts/verify-clean-clone.sh`, run in K05 on the final code (it replaced the earlier runs of K01 and K04): a clone of commit `15881f7` with its project images built without cache in its own Compose project, started with no `.env` file, checked (500 free seats, one booking, restart keeps it), `pnpm install --frozen-lockfile`, `npm test` (55 files, 390 tests passed), a load run (1,000 users, 7 ms p95, 0 double bookings), torn down; exit code 0. | The script itself, on 2026-12-16 (UTC lines `09:56Z` to `09:59Z`); only the header was added by hand, as the header says. | last `73a1bd9`, first `67b1a4d`, 2026-12-16 | Behaviour on another operating system. The header says the pnpm download store of the host was used. The refusal with the development stack running, the missing `lsof` case and the failure branches of the script were not run again in K05. Commits made after `15881f7` were not cloned in this run. |
| `readme-walkthrough.txt` | The commands of README.md followed in a clone of commit `3d700f2` (start, the curl examples, `npm test` with 55 files and 388 tests, the load script, stop, start, `down`, `down -v`; then a second part with `test:unit` before and after the build, `typecheck`, `lint` and `format:check`), with their results, and which commands were not followed in a clone. | Its header: L01, 2026-12-16, own Compose project; the development stack was stopped for it and started again. | last `7f3917c`, first `9c0ee75`, 2026-12-16 | `test:core`, `test:integration` alone, `test:resilience`, `test:e2e` and `npm run coverage` were not followed in a clone (the file lists them). |
| `load-test-results.txt` | `npm run load` (1,000 users per run, new event of 500 seats per run): the runs, the setup, query plans (EXPLAIN), and the diagnosis of the slow ones. A last section holds later runs quoted from the coordinator's record without their output (added in K04). The file states a miss: of 15 runs with the final script, 11 had a p95 under 500 ms and 4 were over. Zero double bookings in every run. | Its header: real output of `npm run load` on this machine with the sampling around it; nothing edited, host names and paths removed. | last `46e7d65`, first `8780310`, 2026-12-16 | A cause for every slow run: it was measured for two runs and inferred for the others, as the header says. Other containers on the machine were running during every run, so the timings carry that noise. Not a benchmark of another machine. |
| `review.md` | The record of the AI reviews: the final review of K02 (five read-only passes and a second reader per finding, 20 findings confirmed, what was fixed and the known limits), the closing fixes of K04, and the final review of K05 (four readers, 28 findings, 22 of the 23 about this branch confirmed as written). | Written by the review tasks from the reviewers' reports. The reports themselves are kept outside the repository. | last `28889bd`, first `f59a7dd`, 2026-12-16 | Any human review. It says so in its first lines. The reviewers' raw reports are not here. |

## Screenshots of the web page

Taken for the web tasks H03 (`h03-*`), H04 (`h04-*`) and H05 (`h05-*`), in English and Arabic, with invented user names.
The method is not recorded in the files; the commit messages say only that the names are invented (TASKS.md asks for the
screenshots to come from the browser test run and for every image to be looked at).

| Files | Shows | Commit, date | Does not show |
|---|---|---|---|
| `h03-name-{en,ar}-{desktop,phone}.png` | The name form ("Who is booking?" and its Arabic version), at desktop and phone width (looked at: the English desktop one). | `d099bd5`, 2026-12-16 | The page after later changes (H04, H05 changed the layout). Kept as the record of H03. |
| `h04-fix-answer-{en,ar}-429.png`, `h04-sticky-{1,6}-{en,ar}.png` | The answer shown after a refused hold (429) and the sticky selection panel at phone width, with 1 and with 6 seats selected (checked by looking at one of them). | `d50d2e8` (fix-answer), `6e5aee2` (sticky), 2026-12-16 | Behaviour: a picture shows one moment. The tests in `tests/e2e/` check the behaviour. |
| `h05-board-{en,ar}-{desktop,phone}.png`, `h05-fix-answer-{en,ar}-409.png` | The final board in both languages and widths, and the answer to a hold on a seat that is taken (409). | `efba376`, 2026-12-16 | The same limits as above. They replace the `h04-board-*` and `h04-fix-answer-*-409` files of the earlier task. |

## Not in this folder

- The reviewers' raw reports and the logs of each task's run. They are in the local working folder of the owner and are not
  published; what is kept for each task is the saved output above and the record of the AI sessions in
  [docs/ai-session/](../docs/ai-session/README.md).
- Results of any CI run on GitHub for the final commits. The workflow ran on GitHub, all green, for four earlier commits only, not for the commits of K05 (see `review.md`).
