# Database design

The exact DDL is [docs/schema.sql](schema.sql). This file explains it and does not repeat it. The file was copied unchanged into the first migration, `packages/database/prisma/migrations/0001_initial/migration.sql`, which is what creates the tables; the comment at the top of the SQL dates from Phase 0, before the application existed. The Phase 0 probe applied it to PostgreSQL 18.7, and the database refused the 9 illegal writes it tried ([evidence/phase0-design-probe.txt](../evidence/phase0-design-probe.txt)). That was a probe with a throwaway model, not the application.

Rules the schema serves: [SPEC §4.2](../SPEC.md#42-the-database-refuses-bad-states-on-its-own). Transaction protocol: [docs/CONCURRENCY_AND_CONSISTENCY.md](CONCURRENCY_AND_CONSISTENCY.md).

## 1. Entity-relationship diagram

One line per foreign key in `schema.sql` (13). Labels give the constraint or what it enforces. Tables `outbox` and `idempotency_records` have no foreign keys. `seats.booking_id` has no foreign key of its own: it is checked through `booking_seats`. `bookings.event_id` and `outbox.event_id` do not reference `events`.

```mermaid
erDiagram
    events ||--o{ waitlist_entries : "event_id"
    events ||--o{ holds : "event_id"
    events ||--o{ seats : "event_id"
    waitlist_entries |o--o| holds : "offer: (event_id, user_id, waitlist_entry_id)"
    holds ||--o| bookings : "(event_id, user_id, hold_id)"
    holds ||--o| bookings : "(hold_id, hold_status) = confirmed"
    holds ||--o{ hold_seats : "(hold_id, event_id)"
    seats ||--o{ hold_seats : "(event_id, seat_id)"
    bookings ||--o{ booking_seats : "(booking_id, event_id)"
    seats ||--o| booking_seats : "(event_id, seat_id), also unique"
    holds |o--o{ seats : "held_seat_has_active_hold, deferred"
    hold_seats |o--o{ seats : "held_seat_is_member"
    booking_seats |o--o{ seats : "booked_seat_is_member"

    events {
        text id PK
        text name
        timestamptz starts_at
        text timezone
    }
    waitlist_entries {
        uuid id PK
        bigint seq UK
        text event_id FK
        text user_id
        text section
        int seat_count
        text status
        timestamptz joined_at
    }
    holds {
        uuid id PK
        text event_id FK
        text user_id
        text status
        timestamptz created_at
        timestamptz expires_at
        timestamptz ended_at
        uuid waitlist_entry_id UK
    }
    bookings {
        uuid id PK
        uuid hold_id UK
        text hold_status
        text event_id
        text user_id
        timestamptz confirmed_at
    }
    seats {
        text event_id PK
        text seat_id PK
        text section
        int row_no
        int seat_no
        text state
        uuid hold_id
        uuid booking_id
        text hold_status
    }
    hold_seats {
        uuid hold_id PK
        text event_id PK
        text seat_id PK
    }
    booking_seats {
        uuid booking_id PK
        text event_id PK
        text seat_id PK
    }
    idempotency_records {
        text user_id PK
        text key PK
        text fingerprint
        int response_status
        text response_body
        timestamptz created_at
        timestamptz expires_at
    }
    outbox {
        uuid id PK
        text work_key UK
        text type
        int schema_version
        text event_id
        jsonb payload
        text correlation_id
        timestamptz created_at
        timestamptz available_at
        timestamptz claimed_until
        int resend_count
        timestamptz published_at
        timestamptz completed_at
        text last_error
    }
```

Foreign keys that use several columns are listed in the labels. `seats.hold_status` is a generated column: it is `'active'` when `hold_id` is set, otherwise null. It exists so a foreign key can require "this hold is active" without a second writable flag.

## 2. What each table owns

| Table | Owns | Notes |
|---|---|---|
| `events` | Identity, name, UTC start, IANA timezone | Seeded once. Its row is the lock all writers take |
| `seats` | **Current** ownership of each seat: `state` plus `hold_id` or `booking_id` | The only place that says who owns a seat now. 500 rows per event |
| `holds` | Lifecycle of every hold, offers included | `waitlist_entry_id` set means offer. Rows are kept after they end |
| `hold_seats` | Which seats a hold covered | Kept after release, so history survives |
| `bookings` | One permanent record per confirmed hold | Never changes after insert |
| `booking_seats` | Which seats a booking covers | Permanent. Second defence against double booking |
| `waitlist_entries` | The queue. `seq` gives the join order | `offered` and `cancelled` rows are kept |
| `idempotency_records` | The first response per `(user, key)` for 24 hours | Body stored as text so a replay is byte for byte |
| `outbox` | Durable background work and its completion | `completed_at` is also the consumer's duplicate check (D4) |

There is no `seat_allocations`, `sections` or `processed_messages` table. The owner's brief sketches them; [SPEC §2](../SPEC.md#2-decisions-that-need-the-owners-approval) (D4) and the one-row-per-seat design replace them.

## 3. Constraints that are not obvious

| Constraint | Why it exists |
|---|---|
| `seat_owner_matches_state` | A seat in `free` or `handoff` has no owner; `held` has only a hold; `booked` has only a booking. A seat cannot have two owners (R1) |
| `held_seat_has_active_hold`, foreign key `(hold_id, hold_status)` to `holds (id, status)`, **deferred** | A `held` seat must point at a hold that is `active` at commit. Deferred, because confirm sets the hold to `confirmed` first (the booking needs that) and moves the seats afterwards, inside one transaction |
| `held_seat_is_member`, `booked_seat_is_member` | The owner must also list the seat in its membership table. A seat cannot be "held" by a hold that never covered it |
| `holds.UNIQUE (id, status)` | Target of `held_seat_has_active_hold` and of the booking's `(hold_id, hold_status)` key |
| `holds.UNIQUE (id, event_id)`, `hold_seats` foreign key `(hold_id, event_id)` | A hold cannot cover seats of another event |
| `holds.UNIQUE (event_id, user_id, id)`, `bookings` foreign key `(event_id, user_id, hold_id)` | A booking has the same user and event as its hold |
| `waitlist_entries.UNIQUE (event_id, user_id, id)`, `holds` foreign key `(event_id, user_id, waitlist_entry_id)` | An offer belongs to the same user and event as its entry |
| `holds.waitlist_entry_id UNIQUE` | One offer per entry, ever (R7). Nulls do not collide, so ordinary holds are unaffected |
| `bookings.hold_id UNIQUE`, `bookings.hold_status` pinned to `'confirmed'` by a CHECK, foreign key `(hold_id, hold_status)` | A hold is booked once, and only a confirmed hold can be booked (R5). A confirmed hold that has a booking cannot be changed to another status |
| `hold_lasts_ten_minutes` | `expires_at = created_at + 10 minutes` (R4). It cannot tell whose clock made `created_at` |
| `hold_ended_at_matches` | `ended_at` is set exactly when the status is not `active` |
| `booking_seats UNIQUE (event_id, seat_id)` | A seat appears in at most one booking, however the application behaves (R1) |
| `seat_id_matches_position` | `B-4-7` must equal section, row and number; the id cannot drift from its coordinates |
| `idempotency_records` CHECK on `expires_at`; `response_body` is `text` | 24-hour life fixed by the row; `jsonb` would reorder keys and change the replay |
| `outbox.work_key UNIQUE` | One piece of logical work once; re-inserting with `ON CONFLICT DO NOTHING` makes release and recheck safe to repeat |
| Encoding check in the first statement | Names may be Arabic and `char_length()` must count characters. The migration stops unless the database is UTF-8 |

**Write order the keys force.** Only `held_seat_has_active_hold` is deferred. The others are checked at the end of each statement, so rows must be written in dependency order:

- Create hold: `holds`, then `hold_seats`, then `seats`.
- Confirm: set the hold `confirmed`, then `bookings`, `booking_seats`, then `seats` (state `booked`, `hold_id` cleared).
- Release: change `seats` and the hold in any order; the deferred check runs at commit.

An implementation that writes in another order fails loudly at the first statement. That is intended.

## 4. Indexes

The purposes below are design intent. The plans of the main queries are in [evidence/load-test-results.txt](../evidence/load-test-results.txt) (the EXPLAIN section). The tables there are small, so the planner picks sequential scans in places; nothing near 50,000 seats was checked.

| Index | Serves |
|---|---|
| `waitlist_one_waiting_per_section` (unique, partial) | One waiting entry per user and section: the `ALREADY_ON_WAITLIST` rule |
| `waitlist_fifo` (event, section, seq; partial `waiting`) | The allocation walk in join order, and the `position` count |
| `holds_one_active_per_user` (unique, partial) | R2, and finding a user's active hold in an event |
| `holds_active_deadline` (`expires_at`; partial `active`) | Finding overdue active holds: repair, and the release of overdue holds in allocation |
| `bookings_by_user` (user, `confirmed_at`) | The bookings list in `GET /me` |
| `seats_by_hold` (`hold_id`; partial not null) | Finding the seats of a hold when releasing or confirming |
| `seats_allocatable` (event, section, row, number; partial `free`, `handoff`) | Picking seats for an offer in the required order |
| `idempotency_expiry` (`expires_at`) | Batched clean-up of expired records |
| `outbox_due` (`available_at`; partial unpublished and not completed) | The relay's claim of due work |
| `outbox_in_flight` (`published_at`; partial published and not completed) | The reconciler's search for stuck work |

Not covered by an index: `GET /me` has no event id in its path, and `holds_one_active_per_user` and `waitlist_one_waiting_per_section` both start with `event_id`. No index starts with `user_id` on `holds` or `waitlist_entries`. At one event this is a small table. It matters only if the list of events grows.

## 5. What SQL cannot enforce here

These are enforced by the transaction protocol and checked by [tests/invariants.sql](../tests/invariants.sql) after the integration tests that change seats and after load runs.

| Rule | Enforced by | Checked by |
|---|---|---|
| An active hold owns **all** its seats (the foreign keys only say each held seat has an active hold) | Hold and seat writes in one transaction | `R3_active_hold_does_not_own_its_seats` |
| A hold has 1 to 6 seats | Request validation | `hold_without_seats` checks only for zero. **Nothing checks more than six** |
| A booking covers exactly the seats of its hold | Confirm transaction | `R5_booking_seats_differ_from_hold` |
| A confirmed hold has a booking | Confirm transaction | `R5_confirmed_hold_without_booking` |
| An offer has the entry's section and seat count | Allocation | `R7_offer_size_or_section_wrong` |
| Statuses only move forward: `active` to an end state; `waiting` to `offered` or `cancelled` | Code only. No trigger, so a stray `UPDATE` can reopen an ended hold | Partly: a reopened hold that lost its seats shows as `R3_active_hold_does_not_own_its_seats` |
| `created_at` comes from the database clock after the lock | Code only | A test compares it with `clock_timestamp()` ([tests/integration/holds-api.test.ts](../tests/integration/holds-api.test.ts)) |
| Every active hold has pending expiry work; every `handoff` seat has pending allocation work | Same transaction as the change; repair loop as backstop | `R10_*` checks |
| FIFO order of offers | Allocation walks by `seq` | Not checkable from the final state; the waitlist tests carry it |
| Exactly 500 seats per event | Seed | `GET /seats` test counts 500 for the seeded event |
| Same-event consistency of `outbox.event_id` and `bookings.event_id` | Code. `bookings.event_id` is tied to the hold's event through a foreign key; `outbox.event_id` has none | None |

## 6. Retention

[SPEC §5](../SPEC.md#5-background-work-r10) item 6 deletes two things, hourly and in batches: expired idempotency records, and outbox rows completed more than 24 hours ago. **Everything else is kept.** No deletion or archive rule exists for holds, hold seats, bookings, booking seats or waitlist entries, and this file adds none. Bookings are permanent by definition. Clean-up of old ended holds at a larger scale is discussed in [docs/PERFORMANCE_STRATEGY.md](PERFORMANCE_STRATEGY.md).

Deleting an outbox row frees its `work_key`. A message whose row is gone is logged as a warning and acknowledged, and nothing changes ([SPEC §5](../SPEC.md#5-background-work-r10), point 3).

## 7. Migration rules

From the employer's task and [SPEC §9](../SPEC.md#9-setup-and-topology):

- Migrations are explicit SQL files, applied by the one-shot `migrate` service before any API or worker starts. The ORM never creates or changes tables.
- The seed is safe to repeat and never resets seats or any user data. A restart keeps data.
- The migration stops if the database encoding is not UTF-8.
- PostgreSQL 18 images keep data under `/var/lib/postgresql`; the volume mounts there.

**Proposals** (not in SPEC.md): a migration is never edited after it is merged, only followed by a new one; a change that adds a constraint to a table with data states how existing rows are checked first. The Prisma schema file (`packages/database/prisma/schema.prisma`) mirrors the SQL by hand and is never used to change the database, because constraints such as partial indexes, deferred keys and CHECKs live only in the SQL.
