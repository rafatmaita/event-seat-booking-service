# RabbitMQ design

This describes the messaging as built (`packages/messaging`, `apps/worker`) and checked by the tests named in [FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md) and [evidence/](../evidence/). The rules are in [SPEC section 5](../SPEC.md#5-background-work-r10), which this file expands but does not replace. It assumes decision D2 (built-in delayed retry) as recommended in [SPEC section 2](../SPEC.md#2-decisions-that-need-the-owners-approval).

Principle: PostgreSQL decides what must happen and when; RabbitMQ delivers it. Losing every message must never lose work.

## 1. Topology

| Object | Type | Notes |
|---|---|---|
| `booking.commands.v1` | direct exchange, durable | Routing key = message type |
| `holds.expire` | quorum queue, durable | Routing key `hold.expire` |
| `waitlist.allocate` | quorum queue, durable | Routing key `waitlist.allocate` |
| `booking.dlx` | fanout exchange, durable | Dead-letter exchange |
| `booking.dlq` | quorum queue, durable | Bound to `booking.dlx`; no routing key needed |

Arguments of `holds.expire` and `waitlist.allocate`, as in SPEC:

| Argument | Value |
|---|---|
| `x-queue-type` | `quorum` |
| `x-dead-letter-exchange` | `booking.dlx` |
| `x-delayed-retry-type` | `failed` |
| `x-delayed-retry-min` | 2000 |
| `x-delayed-retry-max` | 10000 |
| `x-delivery-limit` | 5 |

How retry works. With delayed retry the broker, not the application, holds a failed message back: delay = `min(min x delivery count, max)` (RabbitMQ quorum queue documentation), so 2, 4, 6, 8, 10 s. `failed` means only deliveries whose count was raised are delayed: `basic.reject` with `requeue = true`, or a channel closing with deliveries unacknowledged. A message is dead-lettered when its count exceeds the limit. This document reads that as: the first delivery plus five retries are allowed, the sixth failure goes to the DLQ. That gives five delays, about 30 s of waiting plus the time each attempt takes. If an attempt runs to the 15 s statement timeout, the whole sequence can pass 60 s, so the reconciler may re-send while a retry is still pending. This is harmless (section 6) and is not a guarantee either way.

Rules for the consumer:

- Transient failure (timeout, deadlock, lost connection, 503-type error): `basic.reject(requeue = true)`. Never `basic.nack`: it does not raise the count, so a poison message would loop for ever.
- Unknown `type` or unsupported `schemaVersion`: `basic.reject(requeue = false)`. It dead-letters at once to `booking.dlq`.
- A crash of the worker also raises the count of every unacknowledged delivery, so a message that kills its worker repeatedly ends in the DLQ too.

Dead-lettering from a quorum queue is at-most-once by default. That is acceptable: the authoritative copy is the `outbox` row, not the message.

Topology and consumers are created in amqplib's recovery `setup` function ([SPEC section 5](../SPEC.md#5-background-work-r10)). Redeclaring a queue with different arguments fails with `PRECONDITION_FAILED`, so a change to the table above needs a new queue name or an explicit delete during a maintenance step.

Publisher and consumer use separate channels on the same connection. Consumers: one per queue per worker, prefetch 3 each. Two queues give at most 6 deliveries in progress, which leaves 2 of the worker's 8 connections for the relay and the reconciler. RabbitMQ does not support one channel-wide limit on quorum queues, so the limit is per consumer.

A resource alarm (disk or memory) makes RabbitMQ block the connections that publish: it sends `connection.blocked` and stops reading from them. The publisher listens for `blocked` and `unblocked`; while blocked, `ready()` is false and the relay claims nothing, so the alarm does not use up leases or buffer copies that cannot be withdrawn. The consumers share that connection (a separate one was not added, to keep the worker simple), so while the alarm lasts their acknowledgements are not read either and they stall at prefetch 3. This is safe, because `completed_at` makes a repeated delivery harmless, and the work goes on when the alarm ends. Test: `tests/core/broker.test.ts` sends the `blocked` and `unblocked` frames through a proxy; a live alarm was not provoked.

## 2. Envelope

Fields as in SPEC: `messageId`, `type`, `schemaVersion` (1), `correlationId`, `eventId`, `payload` (`{holdId}` or `{section}`), `createdAt`. `messageId` is `outbox.id`. No user names. The AMQP properties carry `messageId`, `type`, `persistent` and `contentType: application/json`. Payload shape is validated on receipt; the whole payload is not logged by default.

## 3. Parts and who may do what

| Part | Reads | Writes | Notes |
|---|---|---|---|
| API and use cases | | inserts `outbox` rows with `ON CONFLICT (work_key) DO NOTHING` | Never publishes |
| Relay | due rows | `claimed_until`, then `published_at` | Only publisher. Every 250 ms, batch 50, lease 30 s |
| Consumer | its row, locked | `completed_at`; or a new `available_at` for an early message; or `last_error` after a failure | Acks after commit |
| Reconciler | stuck rows | clears `published_at` and `claimed_until`, sets `available_at`, `resend_count` + 1 | Only writer of `resend_count`. Every 5 s |
| Repair | overdue holds, `handoff` seats | inserts or reopens rows | Under the event lock; logs an error if it finds anything |
| Clean-up | old rows | deletes | Hourly |

Relay detail beyond SPEC: the relay does not claim rows while the publisher channel is down, so a broker outage does not burn leases. The confirm timeout is 5 s (`CONFIRM_TIMEOUT_MS`), below the 30 s lease. A returned (unroutable) message or a missing confirm leaves the row unmarked; it becomes due again when the lease expires.

## 4. Sequence diagrams

Normal path, hold expiry.

```mermaid
sequenceDiagram
    participant A as API
    participant P as PostgreSQL
    participant R as Relay in a worker
    participant Q as RabbitMQ
    participant C as Consumer in a worker
    A->>P: commit hold and hold.expire row with available_at = expires_at
    Note over P,R: expires_at passes
    R->>P: claim due row, lease 30 s, short transaction
    R->>Q: publish persistent and mandatory, same messageId
    Q-->>R: confirm, not returned
    R->>P: set published_at if the claim is still ours and the row is not completed
    Q->>C: deliver
    C->>P: BEGIN, event lock, clock_timestamp, lock outbox row
    C->>P: hold released, completed_at set, COMMIT
    C->>Q: ack
```

Duplicate delivery. The same message arrives again, from a lost ack, a relay crash after publish, or a reconciler re-send.

```mermaid
sequenceDiagram
    participant Q as RabbitMQ
    participant C1 as Consumer 1
    participant C2 as Consumer 2
    participant P as PostgreSQL
    Q->>C1: deliver messageId X
    Q->>C2: deliver messageId X again
    C1->>P: BEGIN, event lock, lock outbox row X
    C2->>P: BEGIN, wait for the event lock
    C1->>P: apply effect, set completed_at, COMMIT
    C1->>Q: ack
    C2->>P: lock outbox row X, completed_at is set
    C2->>P: COMMIT with no change
    C2->>Q: ack
```

Crash recovery. A worker is killed after the first write and before commit; this is the T3 scenario.

```mermaid
sequenceDiagram
    participant Q as RabbitMQ
    participant W1 as Worker 1
    participant W2 as Worker 2
    participant P as PostgreSQL
    participant Rc as Reconciler
    Q->>W1: deliver allocate message
    W1->>P: BEGIN, insert offer hold
    Note over W1: killed with SIGKILL
    P-->>P: transaction rolled back, row still not completed
    Q->>Q: connection closed, delivery returns to the queue
    Q->>W2: redeliver
    W2->>P: BEGIN, allocate, set completed_at, COMMIT
    W2->>Q: ack
    Note over Rc,P: If the message is lost instead, after 60 s or more the reconciler clears published_at and the relay publishes the same messageId again
```

## 5. Early message

A `hold.expire` message that arrives before `expires_at` is rescheduled: in one transaction set `available_at = expires_at`, `published_at = NULL`, `claimed_until = NULL`; do not set `completed_at` ([SPEC section 5](../SPEC.md#5-background-work-r10)). The relay publishes it again at the right time. The message is acknowledged after that commit.

## 6. Reconciler, repair, and why re-sending is safe

- Re-sending keeps `messageId`. The consumer's check is `completed_at`, which commits with the effect, so a second delivery sees finished work and does nothing. A separate dedup table could wrongly block work that was published but never done; this design has none (D4).
- Delay before a re-send: `60 s x 2^least(resend_count, 3)` plus up to 20% jitter, so 60, 120, 240 then 480 s at most. The row is never abandoned: an exhausted retry budget ends in the DLQ, and the reconciler still re-sends the row.
- Repair covers the case where no row exists at all, such as an overdue hold with no expiry row.

## 7. Dead-letter queue and re-drive

Principle: re-drive means making the `outbox` row due again. Do not copy messages out of the DLQ. Only the relay publishes, and only the reconciler changes `resend_count`; a shovel from the DLQ would break both and bypass the `completed_at` guard.

An unfinished poison row is re-sent by the reconciler indefinitely, so each cycle can add another DLQ copy. DLQ depth therefore shows how many times work failed, not how much work is lost.

Commands use `rabbitmqctl` because the broker image has no management UI ([SPEC section 9](../SPEC.md#9-setup-and-topology)).

1. **Detect.** `docker compose exec rabbitmq rabbitmqctl list_queues name messages` shows `booking.dlq` above 0. In SQL: `SELECT id, type, work_key, resend_count, last_error FROM outbox WHERE completed_at IS NULL AND published_at IS NOT NULL ORDER BY published_at`.
2. **Find the cause.** Worker logs carry `messageId` and `correlationId`, not payloads. Look up the row by `id`.
3. **Fix the cause and deploy.** Re-driving first only fails again.
4. **Make the row due.** Either wait for the reconciler (at most about 10 minutes with jitter, section 6), or run, for the chosen ids only:
   `UPDATE outbox SET published_at = NULL, claimed_until = NULL, available_at = clock_timestamp() WHERE id = ANY ($1) AND completed_at IS NULL;`
   This does not touch `resend_count`. Guard: the `completed_at IS NULL` condition, so finished work is never reopened.
5. **Verify.** The rows have `completed_at`; `tests/invariants.sql` for the event returns no rows.
6. **Clean the DLQ.** Once step 5 holds, `rabbitmqctl purge_queue booking.dlq`. Purging never loses work, because the outbox row is the record. Do it only after step 5 so the copies stay available for diagnosis until then. A message in the DLQ with no matching row (unknown type or version, or sent by hand) is inspected, then purged.

## 8. Special cases

1. **A message whose event or outbox row does not exist** (cleaned up after 24 hours, deleted test event, database restored from older state): log a warning, change nothing, acknowledge. The work was finished, or there is nothing left to do it on.
2. **`outbox.last_error`** is written by the consumer after the failed transaction has rolled back, in its own one-row update, before the reject. If that write fails too, it is only logged.
3. **AMQP heartbeat** is 15 s, so the broker closes a frozen worker's connection after about 30 s and its unacknowledged deliveries return. A process that still sends heartbeats but is stuck keeps its deliveries until the broker's consumer timeout; in that case the reconciler's re-send reaches the other worker.
4. **Work that never succeeds** is re-sent for as long as it is unfinished, every 8 to 10 minutes at most. Each round adds one copy to `booking.dlq`. The queue has no limit, so its depth is the first thing to alert on.
