# Plan

How the work in [TASKS.md](TASKS.md) is sequenced, checked and cut. What is being built: [SPEC.md](SPEC.md).

**Status (2026-12-16):** the build is done up to K05, and the documents of L01 and the evidence index and AI session export of L02 are written (on the L02 branch; see [evidence/README.md](evidence/README.md) and [docs/ai-session/README.md](docs/ai-session/README.md)). The owner approved the spec, decisions D1–D5 and this plan on 2026-12-15. K03 (monitoring) was cut, as the list below allows; the CI workflow was kept. Submission (L03) remains.

## Critical path

```text
A02 -> B01 -> B02 -> C01 -> D01 -> D02 -> D03 -> D04 -> G01 -> E01 -> E02 -> E03 -> F01 -> F02 -> G02 -> H01 -> H02 -> H03 -> K01 -> K02 -> L01 -> L02 -> L03
side lines:  F02 -> I01 -> I02 -> K01      G02 -> I02      G02 -> J01 -> K01
```

The correctness core (D01 to F02) is strictly in sequence. I01 can start after F02; the web page (H), the load script (J01) and I02 after G02. They can be written side by side, but they share one Docker stack, so their test runs must not overlap.

T1 can pass after D02, T4 and T5 after G01, T2 after E02, and T3 after F02.

## Gates

A gate is passed only when the evidence exists. Do not start work behind a gate that has failed.

| Gate | After | Question | Evidence needed |
|---|---|---|---|
| 0 Approval | A02 | Has the owner accepted the spec and decisions D1–D5? | Answers and date recorded in SPEC §2 |
| 1 Foundation | C01 | Does one command start a correct, empty system? | `up -d --build --wait` exits 0; two API instances answer; 500 free seats; repeating the seed changes nothing |
| 2 Core | D04 | Are holds, confirms, cancels and keys correct without workers? | T1, `schema`, `deadline` and `release` pass; `holds-api` passes except the one case that needs the waitlist endpoint (F01); T5 passes except the two cases that need G01 |
| 3 Distributed | F02 | Do workers finish each piece of work once, even when killed? | T2, T3, T4, T5 and `waitlist` pass against real RabbitMQ and Redis |
| 4 Product | H03 | Can a person use it in both languages? | Browser tests pass: freshness under 2 s, countdown, offers, right-to-left layout |
| 5 Proof | K02 | Would a stranger get the same result from a clone? | Saved output of all tests, outage tests, three load runs with zero double bookings, and a fresh clone; review findings closed or disclosed |
| 6 Submission | L03 | Is everything true, complete and approved? | Documents checked against evidence, session export reviewed, owner's explicit approval to publish |

At each gate, report finished tasks, commands with exit codes, mistakes found, open risks and time used.

## Timebox

The task suggests 6–8 hours. These are limits, not forecasts. Time spent on Phase 0 is not recorded here and comes on top.

| Work | Tasks | Budget |
|---|---|---:|
| Foundation and schema | B01, B02, C01 | 1 h |
| Holds, keys, rate limit | D01–D04, G01 | 1.5 h |
| Messaging, expiry, waitlist | E01–E03, F01, F02 | 1.75 h |
| Failure windows, error contract | I01, G02 | 0.75 h |
| Web page | H01–H03 | 1.25 h |
| Outages, load, clone, review | I02, J01, K01, K02 | 1.25 h |
| Documents and submission | L01–L03 | 0.5 h |
| **Total** | | **8 h** |

There is no reserve, and with Phase 0 the full list probably exceeds eight hours. Decide on cuts at gate 3, not at the end. Record actual time per task.

## What is cut first

Cut from the top. Mark each cut `skipped` with its reason in TASKS.md and the README.

1. K03: monitoring tools. Keep the runbook text if it is written.
2. The CI workflow in K02. Local commands stay.
3. The OpenAPI page in G02. The error contract stays.
4. Browser tests for offline notice and keyboard use. The behaviour stays and is checked by hand, recorded as a manual check.
5. Slow failure tests in I01 and I02, in this order: one API down, random kills, exhausted retries. The README then says which cases were not tested.

Never cut: the event lock and constraints, T1–T5, the waitlist gate, crash recovery, the load run with its SQL check, the fresh-clone check, DESIGN.md, the README, the AI log. If a required behaviour cannot be proved in time, the README says so.

## Main risks

| Risk | First sign | Fallback |
|---|---|---|
| RabbitMQ's delayed retry does not behave as documented | Queue declaration refused in E01, or the poison-message test in I01 | Reopen decision D2: one retry queue with a fixed delay. Safe in either case, because the outbox re-sends lost work |
| Prisma 7 is awkward with raw locks and the driver adapter | D01 takes more than 45 minutes | Implement `Tx` with `pg` directly and keep Prisma for migrations. Only `packages/database` changes |
| T3 cannot find its freeze point | The test times out while waiting for a blocked worker | Check the write order in D02 and F02. Do not add a hook to the worker |
| The web page takes the time meant for proof | H02 unfinished when its budget is spent | Plain styling. Start J01 and K01, then return |

## Blockers today

| Blocker | Who | Blocks |
|---|---|---|
| Publishing and submitting | Owner only | Last step of L03 |
