# Concurrency and consistency

Status: the argument was written before the code; the protocol is now built. [REQUIREMENTS.md](../REQUIREMENTS.md) links the tests and evidence for each rule. The Phase 0 probe ([evidence/phase0-design-probe.txt](../evidence/phase0-design-probe.txt)) was a model, not the app.

The protocol itself is in [SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock), the operations in [SPEC §4.3](../SPEC.md#43-operations), the gate in [SPEC §4.4](../SPEC.md#44-why-the-handoff-gate-exists), and what users see in [SPEC §4.5](../SPEC.md#45-what-users-see-while-work-is-pending). This file does not repeat them. It adds the argument that the protocol is correct. Where this file and SPEC.md differ, SPEC.md wins.

## 1. The model in three sentences

Every transaction that changes seats, holds, bookings or the waitlist takes the event row lock before it reads anything that decides the outcome, so all such transactions run one after another. The clock is read once, after the lock, so the time used for a decision is never older than the lock acquisition. Constraints in [docs/schema.sql](schema.sql) refuse the bad states that a bug in this protocol would create.

## 2. Linearization point of each write

The serial order of writes is the order in which transactions acquire the event lock. Their effects become visible to other sessions at COMMIT, which happens while the lock is still held, so visibility order equals lock order. `T` is the value from `clock_timestamp()` read right after the lock.

| Write | Decision point | Effect visible at |
|---|---|---|
| Create hold | Event lock acquired; `T` sampled; seats checked after that | Commit |
| Confirm | Event lock, then `T < expires_at` | Commit |
| Cancel | Event lock, then status and `T` check | Commit |
| Expire (worker) | Event lock, then `T >= expires_at` and status check | Commit |
| Allocate (worker) | Event lock, then outbox row lock, then the walk over entries | Commit |
| Join / leave waitlist | Event lock. `seq` is assigned inside, so `seq` order equals lock order | Commit |
| Idempotent replay | Either the unlocked record read ([SPEC §7.3](../SPEC.md#73-order-of-checks-on-post-holds-and-the-r8r9-conflict-d3) step 2) or the repeat read under the key lock | Nothing changes |
| Rate-limit decision | The Redis script call. Outside PostgreSQL, so outside this order | Redis only |

Consequence that follows from the table: a confirm can commit a few milliseconds after `expires_at`, as long as `T` was before it. The deadline applies to the decision instant, not to the commit instant. A client can never see a successful confirm for a decision made at or after `expires_at`.

## 3. Who takes which lock

| Taker | Locks, in order | Waits while holding another lock? |
|---|---|---|
| API write with `Idempotency-Key` | key advisory lock, event row, then rows it writes | Yes: waits for the event row while holding the key lock |
| API write without a key; cancel; waitlist join and leave | event row, then rows it writes | Yes: row locks after the event row |
| Consumer (expire, allocate) | event row, then its own outbox row, then rows it writes. Allocate may also complete other `hold.expire` rows when it releases overdue holds | Yes |
| Repair (inside the reconciler loop) | event row, then rows it writes | Yes |
| Relay claim | outbox rows, `FOR UPDATE SKIP LOCKED` | No: skips locked rows |
| Relay mark-published | one outbox row per statement, guarded update | It may wait for a row a consumer has locked, while holding nothing |
| Reconciler pick | outbox rows, `FOR UPDATE SKIP LOCKED`, then updates the rows it locked | No |
| Clean-up | batched deletes of rows completed over 24 hours ago, and of expired idempotency records | See §4, point 6 |
| Reads (`GET`) | none | n/a |

Order for any taker that holds more than one of these: **key advisory lock, then event row, then any other rows.** Below the event row the order does not matter between business transactions, because only one of them runs at a time. The other takers touch only `outbox` and expired idempotency rows, and never wait while holding one (section 4).

## 4. Deadlock argument

A deadlock needs a cycle in the "waits for" graph. The argument is that no cycle can form.

1. **Business transactions are totally ordered by the event lock.** At most one holds it. A business transaction therefore never waits for a seat, hold, booking or waitlist row held by another business transaction: whoever held it already committed or still holds the event lock, and the waiter does not have the event lock yet.
2. **The key lock comes before the event lock, never after.** A holder of the key lock may wait for the event lock. A holder of the event lock never asks for a key lock. So the key lock cannot be part of a cycle. A hash collision between two different `(user, key)` pairs only makes them wait for each other; it adds no edge in the other direction.
3. **Outbox rows are the only rows non-business takers touch.** The relay claim and the reconciler pick use `SKIP LOCKED` and then update only rows they already hold, so they never wait. They are sinks in the graph: they can be waited for, and they wait for nothing.
4. **Relay mark-published** (and recording a failed publish) updates one row per statement ([SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock)). It can wait for a row that a consumer has locked, but it holds no other row while it waits, so it adds no edge back. The rule matters: one statement that updated many rows could hold row Y while waiting for row X, while a business transaction that completed X waits for Y. That is a cycle.
5. **Other waits end.** A business transaction can wait for an outbox row held by the relay, reconciler or clean-up. Those finish without waiting, so the wait ends.
6. **Clean-up** touches only rows completed more than 24 hours ago (outbox) or already expired (idempotency). Business transactions do not update completed outbox rows. An `ON CONFLICT DO NOTHING` insert that names a row being deleted waits for the delete to finish; the delete waits for nothing a business transaction holds. The clean-up takes its rows with `FOR UPDATE SKIP LOCKED`, so it never waits for an expired idempotency record that a request is overwriting. The overwrite may wait briefly for the clean-up, which waits for nothing, so no cycle can form.
7. **Test helpers** (`lockEvent`, `holdLock` in [tests/support/db.ts](../tests/support/db.ts)) hold locks on purpose and wait for nothing, so they block others but cannot form a cycle. They use their own connections, so the application's `idle_in_transaction_session_timeout` does not apply to them.

**Liveness, not only safety.** A deadlock-free system can still stall. The three timeouts in [SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock) bound it: a session idle inside a transaction is ended after 5 s; any wait for a lock ends after 10 s; any statement after 15 s. An API request that hits one returns 503; a worker message is rejected and retried.

**One connection per transaction** ([SPEC §4.1](../SPEC.md#41-one-lock-then-the-clock)). A transaction must not check out a second pool connection while it holds the event lock. If it did, ten requests could hold all ten connections of one API pool while waiting for the event lock, and the lock holder could wait for an eleventh connection. This is a pool deadlock that PostgreSQL cannot see.

## 5. Race pairs

"Serial" below means: the event lock orders them, either order is legal, and the table gives the result of each order.

| Race | Outcome | Reason |
|---|---|---|
| Hold vs hold, same seat, different users (T1) | First gets 201; every other gets 409 `SEAT_UNAVAILABLE` | Serial. The seat is no longer `free` for the second. `held_seat_*` foreign keys and `UNIQUE (event_id, seat_id)` on `booking_seats` are the second defence |
| Hold vs hold, overlapping multi-seat sets | First wins whole; the loser holds nothing and gets the complete list of unavailable seats | Serial; the check and the writes are in one transaction (R3) |
| Hold vs hold, same user, different seats, no key | One 201; the rest 409 `ACTIVE_HOLD_EXISTS` | Serial; `holds_one_active_per_user` is the second defence |
| Hold vs hold, same user, same key, parallel (T5) | One hold. Others replay the identical response | Key lock queues them; the second finds the record |
| Same key, different body, parallel or later | Original stays; the other gets 422 | Same lock; fingerprint differs |
| Confirm vs expire (T2) | Confirm first with `T < expires_at`: booked, and the later expire finds `confirmed` and completes with no effect. Expire first, or confirm with `T >= expires_at`: 409 `HOLD_EXPIRED`, seats released | Serial; one `T` per transaction |
| Confirm queued behind a slow lock past the deadline | 409 `HOLD_EXPIRED` | `T` is read after the lock, so it is the late time. `now()` would be the early time; forbidden |
| Confirm vs cancel | One wins; the loser gets 409 `HOLD_NOT_ACTIVE` | Serial; the status is re-read under the lock |
| Cancel vs expire | Whoever is first releases; the other is a no-op or 409 `HOLD_NOT_ACTIVE` | Serial |
| Confirm vs confirm, same hold, no key or different keys | One 200; the other 409 `HOLD_NOT_ACTIVE` | Serial; `bookings.hold_id` is unique |
| Confirm vs confirm, same hold, same key | Identical 200 for all | Key lock and stored record |
| Cancel vs cancel | 204, then 409 `HOLD_NOT_ACTIVE` | Serial |
| Release vs a stranger taking a released seat | If someone waits in that section, the stranger gets 409 (seat is `handoff`). If nobody waits, the seat is `free` at once and either order is legal | Release and gate are in one transaction ([SPEC §4.4](../SPEC.md#44-why-the-handoff-gate-exists)) |
| Release vs allocate, same section | Allocate sees every seat released before it. A later release writes its own work item | Serial; work keys differ by cause |
| Allocate vs allocate, same section (two workers, or a duplicate delivery) | One does the work. The other finds nothing to do or the item already completed | Serial; `completed_at` set with the effect |
| Allocate vs the waiting user taking a hold | Whichever is first. If the hold is first, allocate skips the user and keeps their place. If allocate is first, the user's hold request gets 409 `ACTIVE_HOLD_EXISTS` | Serial; R2 |
| Allocate vs leave waitlist | Leave first: entry is `cancelled`, skipped. Allocate first: entry is `offered`; leave returns 204 and changes nothing | Serial; [SPEC §6](../SPEC.md#6-http-api) |
| Join waitlist vs join waitlist, same user and section | One 201; the other 409 `ALREADY_ON_WAITLIST` | Serial; `waitlist_one_waiting_per_section` is the second defence |
| Join vs allocate | A join that commits after allocate is not served by it. A join that commits before is in the walk. `seq` decides order | Serial; `seq` assigned under the lock |
| Join vs release, same section | Join first: the release sees a waiter and gates. Release first: seats are `free`, and a later join does not create an offer | Serial; [SPEC §11](../SPEC.md#11-assumptions-and-known-limits) |
| Hold request vs the user's own overdue hold | The overdue hold is released inside the new request; the new hold is created | Serial; shared release routine |
| Expire by worker vs expire in the hold request | The second finds the hold final and does nothing | Serial |
| Two relays claim the same row | One claims; the other skips it | `SKIP LOCKED` and lease |
| Relay publish vs reconciler reset | The same `messageId` can be in flight twice. The second consumer stops at `completed_at` | Delivery is at-least-once; effect is once |
| Early expiry message vs confirm | The early message reschedules and completes nothing | `T < expires_at` check in expire |
| Clean-up vs key reuse after 24 hours | Expired record is treated as absent and overwritten; either order gives the same result | [SPEC §7.1](../SPEC.md#71-idempotency-r9) |
| Parallel requests, one user, rate limit (T4) | Exactly 10 pass the limiter, the rest 429 | One atomic script call per request |
| Parallel copies of one keyed request at the limit | Counted once; no mix of 201 and 429 | Member derived from the key ([SPEC §7.2](../SPEC.md#72-rate-limit-r8)) |
| Any read vs any write | The read sees the state before or after, never part of a write | Commit is atomic; one statement sees one snapshot |

## 6. Proof sketch per rule

These are arguments, not verified results. The proving tests are listed in [REQUIREMENTS.md](../REQUIREMENTS.md).

- **R1.** A seat has one row and one `state`; a CHECK ties each state to exactly one owner column. A `held` seat must name an `active` hold that lists it; a `booked` seat must name a booking that lists it. All changes happen under the event lock. If the protocol failed anyway, `booking_seats (event_id, seat_id)` is unique and the foreign keys refuse the other cases.
- **R2.** `holds_one_active_per_user` allows one `active` row per `(event, user)`. Under the lock the check comes before the insert, so the constraint is a backstop. Offers use the same insert, so they obey it. An overdue hold is released first, so it does not block a new one.
- **R3.** The availability check and all writes are one transaction under the lock. No other writer can change a seat between the check and the write, so "all free" at check time means "all free" at write time. The 409 lists every seat that was not `free`.
- **R4.** `created_at` is `T`, `expires_at` is `created_at + 10 minutes`, and the CHECK refuses anything else. Using the database clock is a rule the code must follow; the CHECK cannot tell whose clock produced `created_at`.
- **R5.** Confirm and expire both decide under the lock with their own `T`. They are serial. The first to commit leaves a final status; the second reads that status. At `T = expires_at` the hold has expired.
- **R6.** Cancel releases in the same transaction. The cancelling user's ownership ends at commit. Seats may enter `handoff` instead of `free`; they are still not the canceller's ([SPEC §4.4](../SPEC.md#44-why-the-handoff-gate-exists)).
- **R7.** The gate stops a stranger taking released seats before the waitlist. Allocation walks entries by `seq`, offers the first that fits, and uses `holds.waitlist_entry_id` (unique) so an entry can be offered once. Each seat moves from `handoff` or `free` to `held` once, so it goes to one entry. Leftover `handoff` seats become `free` in the same transaction. FIFO order cannot be shown from the final state; the deterministic waitlist tests carry it.
- **R8.** One Lua script decides under Redis's single-threaded execution, so the count and the insert are atomic across both API instances.
- **R9.** The record is written in the same transaction as the outcome, under the key lock. A replay either sees the committed record or waits for the key lock and then sees it. There is no half-written state to recover.
- **R10.** Work is a row in `outbox`, written with the change that causes it. The effect and `completed_at` commit together. A crash before commit loses nothing but the transaction; a crash after commit and before ack redelivers into a completed row. The reconciler re-sends anything stuck. Details and windows: [docs/FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md).

## 7. Reads

SPEC §4.5 fixes what each state looks like to a viewer. Reads take no lock, so they never block writers and writers never block them. Each statement sees a consistent snapshot of committed data.

- `GET /me` is one statement with one clock reading ([SPEC §6](../SPEC.md#6-http-api)), so the three parts (hold, bookings, waitlist) agree with each other.
- `GET /seats` is one statement. A `held` seat stays `held` until the worker releases it, even when its hold is overdue ([SPEC §4.5](../SPEC.md#45-what-users-see-while-work-is-pending)); only the viewer's own live hold (`expires_at > clock_timestamp()`, evaluated per row) is shown as `mine`. This cannot show a seat as `free` that is not.
- A pending seat is never shown as free ([SPEC §4.5](../SPEC.md#45-what-users-see-while-work-is-pending)). A read can lag the writes by at most one poll interval plus relay and worker time ([SPEC §8](../SPEC.md#8-web-page)).

## 8. Not covered by this argument

- Process failures and broker behaviour are in [docs/FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md), not argued here.
- The argument assumes the application follows the protocol. It does not protect against someone running ad hoc SQL without taking the event lock; the constraints are the only defence then.
- No performance claim is made. See [docs/PERFORMANCE_STRATEGY.md](PERFORMANCE_STRATEGY.md).
