# Design

The rules are in [SPEC.md](SPEC.md). Measured numbers come from [evidence/load-test-results.txt](evidence/load-test-results.txt). "Reasoning" means arithmetic, not a measurement.

## 1. How double booking is prevented, and why this way

**One lock, then the clock.** Every change to seats, holds, bookings or the waitlist runs in one transaction. It locks the event row first, then reads the database clock in its own statement. That reading is the only "now" in the transaction. Changes to an event happen in one order, which prevents two holds or two bookings on one seat. A confirm and an expiry cannot both win: confirm succeeds only if its reading is before `expires_at`. `now()` is forbidden here, because it freezes at transaction start, so a confirm that waited for the lock could succeed after its deadline. A test fails if the source contains it, and another queues a confirm behind the lock past the deadline.

**The database refuses bad states.** It cannot see that an active hold lost its seat, so two active holds could list one seat; the lock prevents that and `tests/invariants.sql` checks it. It does refuse a second booking of a seat and a seat with two owners. A held seat must point at an active hold that lists it. A user has at most one active hold per event, a booking can reference only a confirmed hold, and a waitlist entry gets one offer. Eleven direct writes that it must refuse are tested.

**Work is not lost or done twice.** This layer protects background work, not seats. Expiry and waitlist offers are outbox rows, written in the same transaction as the change that causes them. RabbitMQ delivers them at least once. The consumer sets `completed_at` in the same transaction as the effect, so a repeated message finds finished work and does nothing. A worker killed mid-transaction rolls back, and the message returns.

**Why this way.** With 500 seats and short transactions, one lock per event gives one order that is easy to check, and is fast enough: in the six runs on the final review code (K02), hold and confirm p95 was 9 to 14 ms, with about 200 holds per run (the 500 seats run out early, so most of the 1,000 users sent no hold). No double booking in any recorded run. Other runs at the 10 second start window missed the 500 ms target, with p95 up to 3,810 ms ([README](README.md#what-the-runs-showed), [evidence](evidence/load-test-results.txt)). The price: writes for one event cannot run in parallel.

## 2. What breaks first at 50,000 seats and 200,000 people

**Reasoning only. Nothing near this size was run.** The recorded runs have 500 seats and 1,000 users.

- **The seat map breaks first.** A seat is about 67 bytes, so 50,000 seats is about 3.35 MB per response; 200,000 viewers polling once a second is hundreds of gigabytes a second. Fixes: send changes only, share a snapshot per second, then server-sent events.
- **Then the one event lock.** Writes are serial, so the ceiling is one divided by the lock time. At an assumed 5 ms that is 200 writes a second, so 200,000 simultaneous hold requests need about 1,000 seconds. The lock time was not measured as one number; in the one sampled run the longest lock wait was 0.555 s. Commits wait for a disk flush; our slow runs are suspected, not proven, to come from slow flushes.
- **Work that falls due together.** 50,000 holds made in a short time have 50,000 expiry rows due at once. The relay publishes at most 50 rows per 250 ms per worker, so this takes at least 125 seconds. Seats are released late, but a late confirm is still refused.
- **Waitlist allocation** runs under the event lock and is bounded by a section's 100 seats. Larger real sections would hold the lock longer.

After the reads: a waiting room before the write path, a cheap read that rejects taken seats before the lock, then per-section locks in a fixed order, with the unique indexes still enforcing one hold per user.

## 3. What to monitor and alert on

Nothing is monitored today (the task was cut). We would watch:

| Watch | Alert when | Why |
|---|---|---|
| Messages in the dead-letter queue | above 0, then growing | Work failed repeatedly (the outbox row is the record) |
| Age of the oldest due outbox row (expiry lag) | over a minute | Seats not released, offers not made |
| `resend_count` above 0 | any | A message was lost or stuck |
| `tests/invariants.sql` on a schedule | any row | A rule is broken. Page someone |
| Connections waiting for a lock, pool waits, 503 rate | rising | The event lock is saturated |
| p95 per endpoint, expected errors (409, 429) apart from unexpected ones | over 250 ms normally, 500 ms under load | The targets |
| PostgreSQL log flush time | rising | The suspected cause of our slow runs |
| Worker health, RabbitMQ, Redis | unhealthy | Offers and expiries stop, or holds return 503 |

## 4. A rejected approach: Redis as the seat lock

Take a lock in Redis per seat, then write the booking to the database. Quick and common, but rejected. A lock can expire while its holder is paused, or vanish when Redis restarts; two buyers then hold one seat and nothing stops the second write. Seat state would also sit in two stores that can disagree after a crash. In PostgreSQL the guard is a row lock plus constraints, next to the data. Redis only counts hold requests per user; a lost counter relaxes a limit for a minute and breaks nothing. Others: [SPEC §12](SPEC.md#12-approaches-considered).
