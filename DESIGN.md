# Design

The short version. The rules are in [SPEC.md](SPEC.md). Measured numbers come from [evidence/load-test-results.txt](evidence/load-test-results.txt). Anything marked "reasoning" is arithmetic, not a measurement.

## 1. How double booking is prevented, and why this way

Three layers. Each can stop a double booking without the others.

**One lock, then the clock.** Every change to seats, holds, bookings or the waitlist runs in one transaction. It locks the event row first, then reads the database clock in its own statement. That reading is the only "now" for the transaction. So changes to an event happen in one order, and a confirm and an expiry cannot both win: the confirm succeeds only if its reading is before `expires_at`. `now()` is forbidden here, because it freezes when the transaction starts and a confirm that waited for the lock could then succeed after its deadline. A test fails if the source contains it, and another test queues a confirm behind the lock, lets the deadline pass and checks that the confirm fails.

**The database refuses bad states.** A seat has one row, one state and one owner. A held seat must point at an active hold that lists it. A user has at most one active hold per event, a booking can reference only a confirmed hold, and a waitlist entry gets one offer. Nine direct writes that the database must refuse are tested.

**Work is not lost or done twice.** Expiry and waitlist offers are outbox rows, written in the same transaction as the change that causes them. RabbitMQ delivers them at least once. The consumer sets `completed_at` in the same transaction as the effect, so a repeated message finds finished work and does nothing. A worker killed mid-transaction rolls back, and the message returns.

**Why this way.** With 500 seats and short transactions, one lock per event gives one order that is easy to check, and it is fast enough: six runs of 1,000 users gave p95 of 7 to 11 ms, with no double booking in any recorded run. The price: writes for one event cannot run in parallel.

## 2. What breaks first at 50,000 seats and 200,000 people

**Reasoning only. Nothing near this size was run.** The recorded runs have 500 seats and 1,000 users.

- **The seat map breaks first.** A seat is about 67 bytes, so 50,000 seats is about 3.35 MB per response. If 200,000 viewers polled once a second, that is hundreds of gigabytes a second. Fixes: send only changes, share one snapshot per second, then server-sent events.
- **Then the one event lock.** Writes are serial, so the ceiling is one divided by the time a transaction holds the lock. At an assumed 5 ms that is 200 writes a second, so 200,000 hold requests arriving together need about 1,000 seconds. The lock time was not measured as one number; in the one sampled run (500 seats) the longest lock wait was 0.555 s. Each commit under the lock waits for a disk flush, and our slow load runs are suspected, not proven, to come from slow flushes.
- **Work that falls due together.** 50,000 holds made in a short time have 50,000 expiry rows due at once. The relay publishes at most 50 rows every 250 ms per worker, so publishing takes at least 125 seconds. Seats are released late; a late confirm is still refused.
- **Waitlist allocation** runs under the event lock and is bounded by a section's 100 seats. At this scale a section is far larger, so one allocation holds the lock much longer.

After the reads: a waiting room in front of the write path, a cheap read that rejects taken seats before the lock, then per-section locks in a fixed order, with the unique indexes still enforcing one hold per user.

## 3. What to monitor and alert on

Nothing is monitored today (the monitoring task was cut). This is what we would watch.

| Watch | Alert when | Why |
|---|---|---|
| Messages in the dead-letter queue | above 0, then growing | Work failed repeatedly. The depth counts failures, not lost work: the outbox row is the record |
| Age of the oldest due outbox row (expiry lag) | over a minute | Seats not released, offers not made |
| `resend_count` above 0 | any | A message was lost or stuck |
| Repair loop or deadlock log lines | any | By design they never happen, so one is a bug |
| `tests/invariants.sql` on a schedule | any row | A rule is broken. Page someone |
| Connections waiting for a lock, pool waits, 503 rate | rising | The event lock is saturated |
| p95 per endpoint, expected errors (409, 429) apart from unexpected ones | over 250 ms normally, 500 ms under load | The targets |
| PostgreSQL log flush time | rising | The suspected cause of our slow runs |
| Worker health, RabbitMQ alarms, Redis | unhealthy | Offers and expiries stop, or holds return 503 |

## 4. A rejected approach: Redis as the seat lock

Take a lock in Redis per seat, then write the booking to the database. It is quick and common; we rejected it. A lock can expire while its holder is paused, or vanish when Redis restarts, and two buyers then hold the same seat; nothing stops the second write. Seat state would also sit in two stores that can disagree after a crash. In PostgreSQL the same guard is a row lock plus constraints, in the store that holds the data, so it cannot be bypassed. Redis only counts hold requests per user, where a lost counter relaxes a limit for a minute and breaks nothing. Other approaches considered are in [SPEC §12](SPEC.md#12-approaches-considered).
