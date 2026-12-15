# ADR 0002: Event lock and one canonical row per seat

Status: Proposed, awaiting owner approval

## Context

R1 allows one owner per seat under any load. 500 seats, short transactions, and holds that can span sections. Choices are compared in [SPEC §12](../../SPEC.md#12-approaches-considered).

## Options

1. Lock the event row, then use constraints.
2. Lock seat rows in sorted order.
3. SERIALIZABLE transactions with retries.
4. A Redis lock, or Redis as the seat owner.

## Decision

Option 1, at READ COMMITTED. Every write takes the event row lock, then reads `clock_timestamp()` as its own statement. `seats` has one row per seat and one `state` column tied by a CHECK to exactly one owner. Foreign keys and unique indexes in [docs/schema.sql](../schema.sql) are a second defence.

## Consequences

- One serial order that is easy to argue about ([docs/CONCURRENCY_AND_CONSISTENCY.md](../CONCURRENCY_AND_CONSISTENCY.md)).
- Write throughput is bounded by one lock. [SPEC §4.1](../../SPEC.md#41-one-lock-then-the-clock) names it the first write-path bottleneck at large scale.
- Option 2 is the path for a much larger event, after measurement.
- Option 3 would cause retry storms on one hot seat. Option 4 can double-book when a lock is lost, and splits ownership across two stores.
- `now()` is forbidden in these transactions; a model run reproduced the bug it causes.
