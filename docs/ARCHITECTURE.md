# Architecture

Status: built and tested. The API, booking core, database layer, messaging, worker and web page all exist; [TASKS.md](../TASKS.md) has the state of each task and [REQUIREMENTS.md](../REQUIREMENTS.md) the evidence for each rule. Monitoring (K03) was cut. Names, numbers, states and rules are defined in [SPEC.md](../SPEC.md) and are not repeated here; this file shows how the parts fit. Decisions D1 to D5 ([SPEC section 2](../SPEC.md#2-decisions-that-need-the-owners-approval)) were approved as recommended on 2026-12-15, and every document in `docs/` assumes them.

Style: a modular monolith. Booking, hold and waitlist change together in one transaction, so they are not split into services. The API and the worker are two runtimes of the same code base ([SPEC section 12](../SPEC.md#12-approaches-considered)).

## 1. Topology

```mermaid
flowchart TD
    browser["Browser"] --> web["Next.js web, port 3000"]
    client["curl, tests, load script"] --> gateway["Nginx gateway, port 8080"]
    web -->|"same-origin /api rewrite"| gateway
    gateway --> api1["API 1"]
    gateway --> api2["API 2"]
    api1 --> pg[("PostgreSQL")]
    api2 --> pg
    api1 --> redis[("Redis")]
    api2 --> redis
    migrate["migrate, one-shot"] --> pg
    worker1["Worker 1: relay, consumers, reconciler"] --> pg
    worker2["Worker 2: relay, consumers, reconciler"] --> pg
    worker1 -->|"publish"| mq["RabbitMQ"]
    worker2 -->|"publish"| mq
    mq -->|"deliver"| worker1
    mq -->|"deliver"| worker2
```

- PostgreSQL is the authority for seats, bookings, idempotency records and pending work. Redis holds only the rate-limit window. RabbitMQ only delivers work that PostgreSQL has already recorded.
- The API never talks to RabbitMQ. A request commits its work item (outbox row) in the same transaction as the change; a worker publishes it later ([SPEC section 5](../SPEC.md#5-background-work-r10)). Confirm therefore never waits for the broker.
- The relay and the reconciler are loops inside each worker, not separate processes.

## 2. Modules

| Module | Runtime | Responsibility |
|---|---|---|
| Events, Seats | API | Read the event and the seat map; map real seat states to what the viewer sees ([SPEC 4.5](../SPEC.md#45-what-users-see-while-work-is-pending)) |
| Holds, Bookings | API | Create hold, confirm, cancel ([SPEC 4.3](../SPEC.md#43-operations)); `GET /me` |
| Waitlist | API | Join and leave; position |
| Idempotency | API | Fingerprint, replay, 422, record written with the outcome ([SPEC 7.1](../SPEC.md#71-idempotency-r9)) |
| Rate limiting | API | Redis limiter and its place in the order of checks ([SPEC 7.2](../SPEC.md#72-rate-limit-r8), [7.3](../SPEC.md#73-order-of-checks-on-post-holds-and-the-r8r9-conflict-d3)) |
| Health | API | `/health` |
| Expire, Allocate | Worker | Consumers that call the same use cases the API uses (release, allocate) |
| Relay, Reconciler, Repair, Clean-up | Worker | Loops over the `outbox` table ([RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md)) |

Transaction ownership is central: one set of use cases in `booking-core` runs every state change, in the lock order of [SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock). Controllers and consumers only translate input and output. Layout and import rules: [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md).

## 3. Dependency direction

```mermaid
flowchart LR
    api["apps/api"] --> db["packages/database"]
    api --> core["packages/booking-core"]
    api --> cfg["packages/config"]
    worker["apps/worker"] --> db
    worker --> core
    worker --> cfg
    worker --> msg["packages/messaging"]
    db --> core
    msg --> contracts["packages/contracts"]
    api --> contracts
    worker --> contracts
    core --> contracts
    web["apps/web"] --> contracts
```

Arrows point from importer to imported. `booking-core` states what it needs from storage as small interfaces; `database` implements them, so the domain never imports the ORM, `pg`, AMQP or Redis. Nothing imports an app. Details and the forbidden imports: [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md).

## 4. State machines

Allowed states and their meaning: [SPEC section 3](../SPEC.md#3-vocabulary-and-states). Transitions below.

```mermaid
stateDiagram-v2
    [*] --> active : create hold or waitlist offer
    active --> confirmed : confirm before expires_at
    active --> cancelled : cancel
    active --> expired : expire, worker or overdue path
    confirmed --> [*]
    cancelled --> [*]
    expired --> [*]
```

```mermaid
stateDiagram-v2
    [*] --> waiting : join
    waiting --> offered : allocate creates the hold
    waiting --> cancelled : leave
    offered --> [*]
    cancelled --> [*]
```

```mermaid
stateDiagram-v2
    [*] --> free
    free --> held : create hold
    held --> booked : confirm
    held --> free : release, nobody waiting
    held --> handoff : release, someone waiting
    handoff --> held : allocate offers it
    handoff --> free : allocate leaves it over
```

The constraints in [schema.sql](schema.sql) refuse inconsistent states, not illegal transitions. Transitions are enforced by the transaction code only; see [DATABASE_DESIGN.md](DATABASE_DESIGN.md) section 5.

## 5. Sequence diagrams

Create hold. The order of checks is [SPEC 7.3](../SPEC.md#73-order-of-checks-on-post-holds-and-the-r8r9-conflict-d3); inside the transaction, [SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock).

```mermaid
sequenceDiagram
    participant C as Client
    participant G as Nginx
    participant A as API
    participant R as Redis
    participant P as PostgreSQL
    C->>G: POST holds with seatIds
    G->>A: forward, never retried
    A->>A: check identity and key format
    A->>P: read idempotency record when a key was sent
    alt a live record exists
        A-->>C: replay the stored response, or 422 when the fingerprint differs
    else no record
        A->>R: limiter script
        alt Redis down
            A-->>C: 503
        else over the limit
            A-->>C: 429 with Retry-After
        else slot taken
            A->>P: BEGIN, key lock, read the idempotency record again
            A->>A: validate the body, 400 if invalid
            A->>P: event lock, clock_timestamp
            A->>P: check active hold and seats
            A->>P: insert hold, hold seats, seat ownership, hold.expire work item
            A->>P: insert idempotency record
            A->>P: COMMIT
            A-->>C: 201, 400, 404 or 409
        end
    end
```

Confirm. Success only if the clock reading `T` is before `expires_at`.

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    C->>A: POST confirm
    A->>P: BEGIN, key lock
    A->>P: read the idempotency record when a key was sent, replay or 422 if it exists
    A->>P: event lock, clock_timestamp as T
    alt hold unknown or not the caller's
        A-->>C: 404
    else confirmed or cancelled
        A-->>C: 409 HOLD_NOT_ACTIVE
    else expired, or active and T not before expires_at
        A-->>C: 409 HOLD_EXPIRED
    else active and T before expires_at
        A->>P: hold confirmed, booking and seats inserted, seats booked
        A->>P: mark the hold.expire item completed
        A->>P: insert a waitlist.allocate item for each section where this user still waits
        A-->>C: 200 after COMMIT
    end
    Note over A,P: Every outcome is stored with the key before COMMIT
    Note over W,P: The completed expiry item is normally never published. If its message was already in flight, the consumer sees completed_at and stops
```

Cancel. The release routine is shared with expiry and with the overdue-hold path ([SPEC 4.3](../SPEC.md#43-operations)).

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    C->>A: DELETE hold
    A->>P: BEGIN, event lock, clock_timestamp
    alt unknown or not the caller's
        A-->>C: 404
    else not active or overdue
        A-->>C: 409 HOLD_NOT_ACTIVE
    else active
        loop each section of the hold
            alt someone is waiting there
                A->>P: seats to handoff, insert waitlist.allocate item
            else nobody waiting
                A->>P: seats to free
            end
        end
        A->>P: hold cancelled, expiry item completed
        A->>P: insert a waitlist.allocate item for each section where this user still waits
        A->>P: COMMIT
        A-->>C: 204
    end
    Note over W,P: Worker allocation runs after the relay publishes the item, see RABBITMQ_DESIGN.md
```

## 6. Allocation, as the worker runs it

One transaction per section ([SPEC 4.3, Allocate](../SPEC.md#43-operations)).

```mermaid
sequenceDiagram
    participant Q as RabbitMQ
    participant W as Worker
    participant P as PostgreSQL
    Q->>W: deliver waitlist.allocate
    W->>P: BEGIN, event lock, clock_timestamp, lock the outbox row
    alt row missing or completed_at set
        W->>Q: ack, nothing changed
    else work still owed
        W->>P: release overdue holds of users waiting in this section
        loop each waiting entry by seq
            opt the user has no active hold and the count fits
                W->>P: insert hold, hold_seats and hold.expire item
                W->>P: seats to held, entry to offered
            end
        end
        W->>P: leftover handoff seats to free, completed_at set
        W->>P: COMMIT
        W->>Q: ack
    end
```

Two constraints from the test suite on the order of writes inside it:

1. Each offer inserts the hold and its `hold_seats` rows first, then updates the seat rows. The T3 test freezes a worker by locking one seat row and expects the hold insert to have happened already. Inserting `hold_seats` only takes a share lock on the seat row, which a `FOR NO KEY UPDATE` lock does not block, so the order is possible. No seat row is locked earlier in the transaction.
2. Every offer hold gets its own `hold.expire` work item in the same transaction; otherwise `tests/invariants.sql` reports `R10_active_hold_without_expiry_work`.
