# Performance strategy

**Where the numbers come from.** The application was measured on one laptop, once the load script existed: [evidence/load-test-results.txt](../evidence/load-test-results.txt). Those runs are the only measurements. Everything in sections 2, 3 and 5 below is a target set by people, a number taken from [SPEC.md](../SPEC.md), or arithmetic on an assumption that is marked as one, written before the application existed and kept as the reasoning. Section 5 (50,000 seats) is reasoning only: nothing at that size was run.

**What the load runs showed.** The target of p95 under 500 ms was missed in 4 of the 15 runs made with the final script (555, 2084, 3451 and 3380 ms) and met in the other 11. Fourteen earlier exploratory runs at the same 10 s window, made with a script version that kept only the p95, had five more misses (3104, 670, 1115, 3810 and 889 ms); the worst figure recorded is 3810 ms. Two more misses at the 10 s start window (2503 and 1557 ms) are quoted in the evidence file from the coordinator's record, not from output kept here. In the six later runs (K02) it was met every time, with p95 between 7 and 11 ms. With users arriving over a minute (`--window 60`) it was met in every recorded run, the highest being 372 ms. Every run had zero double bookings. The cause of the misses is suspected, not proven: slow flushes of the host's storage while writes wait for the one event lock. The WAL flush time was recorded for eight runs, and it was high in the two slowest of them, but it was not recorded for the other misses. Nothing in the application was changed because of it. Details and the full output are in the evidence file.

## 1. Targets

Targets are what we will measure against. They are not promises ([SPEC §10](../SPEC.md#10-acceptance)). Never change an invariant test to reach one.

| Target | Value | Source |
|---|---|---|
| p95 response time, normal use | under 250 ms | SPEC §10 |
| p95 response time, 1,000-user load run | under 500 ms | SPEC §10 |
| Duplicate bookings or double ownership | 0 | R1; hard requirement |
| Unexpected server errors in the load run | 0 | brief §10; expected 409 and 429 are not failures |
| Seat status visible on the page | within 2 seconds | employer's task; budget in [SPEC §8](../SPEC.md#8-web-page) |

How p95 is defined (which requests count, whether 409 answers count, warm or cold) must be stated next to every reported number.

## 2. Workload arithmetic

**Assumption L1.** One lock hold time `t` per write transaction. Unknown; it is the first thing to measure. The tables use 2, 5, 10 and 20 ms only to show sensitivity.

**Event lock capacity.** All writes for an event run one after another ([SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock)), so the ceiling is `1 / t` writes per second.

| `t` | Ceiling | Share used by 2,000 writes spread over 60 s | Share used by 2,000 writes in a 5 s burst |
|---|---|---|---|
| 2 ms | 500 /s | 7% | 80% |
| 5 ms | 200 /s | 17% | 200% (queues) |
| 10 ms | 100 /s | 33% | 400% (queues) |
| 20 ms | 50 /s | 67% | 800% (queues) |

**The load run** (1,000 users within a minute, each tries 1 to 4 seats, confirms on success; `npm run load`). Assumption L2: each user makes one seat-map read, one hold request and at most one confirm, so at most 3,000 requests and at most 2,000 writes, about 50 and 33 per second if spread evenly. The 500 seats cap successes: at 1 to 4 seats per attempt (mean 2.5 if uniform) at most about 200 holds can succeed, so most hold requests end in a cheap 409. This predicts its shape, not its numbers. The real counts are in the evidence file: about 1,400 to 1,700 requests per run, because most users find the map full and send no hold.

**Polling by open pages.** Each page asks for `/seats` and `/me` once a second ([SPEC §8](../SPEC.md#8-web-page)), so `N` open pages produce `2N` reads per second. A seat in the response, as `{"seatId":"B-4-7","section":"B","row":4,"number":7,"status":"free"}`, is 67 bytes. The 500-seat map is about 33.5 KB before compression; 1,000 pages polling once a second is about 33.5 MB/s. That read load is larger than the write load of the load run, and it is not part of it unless the load script also polls.

**Background work.** Each hold creates one outbox row, and each release can create more. The relay claims at most 50 rows per 250 ms tick ([SPEC §5](../SPEC.md#5-background-work-r10)): at most 200 rows per second per worker, 400 for two, if each tick takes one batch.

## 3. Pool sizing

[SPEC §9](../SPEC.md#9-setup-and-topology): API pools of 10 each, worker pools of 8 each. That is 2 × 10 + 2 × 8 = 36 connections, against PostgreSQL's default `max_connections` of 100.

Why not larger: writes for one event are serial, so extra connections only give more transactions waiting for the lock. They help reads, which do not lock. A pool that is too small queues reads behind waiting writers; one that is too large wastes memory and moves the queue into PostgreSQL. With 200 simultaneous requests (T1) and pools of 20 in total, most requests wait for a pooled connection, not for the lock.

Worker side: prefetch 3 on each of two queues means at most 6 consumer transactions; with the relay and the reconciler that is the whole pool of 8. Consumer work also takes the event lock, so it competes with buyers.

A request waits at most 10 s for a pooled connection and is then answered 503, and no transaction takes a second connection ([SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock)).

## 4. What to measure

Measure first, change second. Some rows were measured in the load runs: the evidence file has p95 per operation, the queries' plans (`EXPLAIN`), and samples of lock waits, CPU and queue depth. The rest were not measured. Profile before changing lock granularity or adding a cache.

| Question | Measure | How |
|---|---|---|
| Is the target met? | p50, p95, p99 and throughput per endpoint, with errors split into expected (409, 429) and unexpected | The load script, from real traffic |
| What is `t`? | Time spent waiting for the event lock; time the lock is held; per-operation transaction time | Timestamps around the lock statement and commit; `pg_stat_activity` wait events |
| Is the pool the limit? | Connections in use, waiting requests, wait time | Pool counters |
| Are indexes used as intended? | Query plans for hold creation, release, allocation, seat map, `/me`, relay claim, reconciler pick | `EXPLAIN (ANALYZE, BUFFERS)` |
| How late is background work? | Expiry lag (completion time minus due time), outbox rows due and their age, queue depth and unacked count, dead-letter count | SQL on `outbox`; `rabbitmqctl list_queues name messages_ready messages_unacknowledged` |
| Is Redis a cost? | Limiter call latency and errors | Client timing |
| How big is a read? | Seat-map size, with and without compression; database time per `/seats` | Response size; plan |
| What does it cost the machine? | CPU and memory per container; disk | `docker stats` or equivalent |
| How fresh is the page? | Time from commit to the seat changing on screen | Browser test |
| Does measuring change the result? | The same run with and without instrumentation | Two runs |

Record with every result: hardware and OS, service versions, container limits, cold or warm start, the load parameters, and the exact command. A result that lacks these is not reported.

## 5. First bottleneck at 50,000 seats and 200,000 people

This is a hypothesis built from arithmetic. It is not a finding.

**Write path.** [SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock) names the single event lock as the limit on writes, and the design does not scale writes past it. If 200,000 hold requests arrived together, the time to drain them is `200,000 × t`: 400 s at 2 ms, 1,000 s at 5 ms, 2,000 s at 10 ms. In front of the lock sit the pools (20 connections for both API instances), so most requests would wait in memory, and a request that waits more than 10 s for the lock is answered 503 ([SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock)); at 2 ms that is at most about 5,000 requests served per 10 s. Expiry work and offers use the same lock. If 50,000 holds were created in a short time, their 50,000 expiry rows fall due together; the relay's claim ceiling of 400 rows per second means at least 125 s to publish them, with seats released late. Late release is not a correctness problem: the deadline is checked against the database clock, and a late confirm is refused.

**Read path.** The same arithmetic suggests the seat-map poll breaks before the lock does if the 500-seat page is scaled unchanged. 50,000 seats is 3.35 MB per response; one poll by each of 200,000 viewers is about 670 GB, and a poll every second is about 670 GB/s. No gateway carries that. So the order of failure between read and write path is decided by measurement, not by this file.

**Other effects at scale:**
- A hot seat. Hundreds of requests for the same front-row seats all take the lock, then fail. Failures cost lock time.
- Allocation. [SPEC §4.3](../SPEC.md#43-operations) bounds an allocation transaction by "a section has only 100 seats". With 50,000 seats a section is larger and a section's waiting list can be long, so one allocation would hold the event lock far longer.
- Idempotency records. About 200,000 users with a few keyed requests and responses under 1 KB would be tens to hundreds of MB for 24 hours. Assumption: response size. Not a first-order problem.

**Path beyond it.** Design only. None of this is built or measured; each step is taken only after a measurement shows the previous one is the limit.

1. Cut read cost: compress responses; send only changes since a version; one shared snapshot per second for all viewers of a section instead of one query per viewer; later, server-sent events. Caching live seat state needs a stated freshness rule (the owner's brief, section 10, restricts it), so that rule must be written first.
2. Admission control or a waiting room, so only as many buyers enter the write path as it can serve.
3. Reject obviously unavailable seats with a cheap read before taking the lock. The locked check stays authoritative.
4. Per-section locks taken in a fixed order, then per-seat locks in sorted order, with R2 kept by its unique index ([SPEC §12](../SPEC.md#12-approaches-considered)). Cross-section holds stay one transaction. R1, R2, R5 and R7 must keep their tests unchanged.
5. A connection pooler in front of PostgreSQL; queues split by event or section; read replicas for non-authoritative reads only; archive ended holds and old outbox rows.
6. A capacity test before each step.

Rejected: Redis as lock or owner of seats, and splitting into separate booking, hold and waitlist services. Reasons are in [SPEC §12](../SPEC.md#12-approaches-considered).
