# Failure scenarios

Design only. Nothing has been built, so every "what happens" is what the design intends. The mechanisms are in [SPEC section 5](../SPEC.md#5-background-work-r10), [RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md) and [INFRASTRUCTURE.md](INFRASTRUCTURE.md); rules are in [SPEC.md](../SPEC.md).

**How to read the Test column.**
- *exists* means a test file is in `tests/` and has **not yet been run against the real stack**. `evidence/phase0-test-selfcheck.txt` ran the suite only against a throwaway stand-in without RabbitMQ, Redis, NestJS, Nginx or Docker. In that run the duplicate-message test failed for lack of RabbitMQ.
- *planned* means no test exists yet.
- No test here is evidence for the real system. The model run in `evidence/phase0-design-probe.txt` covered database-level behaviour only.

Recovery times use the numbers of [SPEC section 5](../SPEC.md#5-background-work-r10): relay every 250 ms, lease 30 s, reconciler every 5 s and a re-send after 60 s or more, delayed retry 2 to 10 s.

## 1. The twelve windows of the brief's failure table

| # | Failure | What happens | What the user sees | Recovery | Test |
|---|---|---|---|---|---|
| 1 | API dies before the database commit | The transaction rolls back. No hold, seat change, idempotency record or work item exists | Connection error; the retry is a first request | Nothing to repair. The event lock is released when the connection drops | planned |
| 2 | API dies after commit, before the response | Hold and idempotency record are committed | No response. Retrying with the same `Idempotency-Key` returns the original 201 body exactly; without a key the retry gets `ACTIVE_HOLD_EXISTS` | Replay from the stored record ([SPEC 7.1](../SPEC.md#71-idempotency-r9)) | Replay: T5 "sent twice" exists. The kill itself: planned |
| 3 | Commit succeeded, broker unavailable | Outbox row stays unpublished. Seat state and the 10-minute deadline are unaffected | Holds, confirms, cancels work and a late confirm is still refused. Expired seats stay `held`, and gated `handoff` seats stay unavailable, until the broker returns ([SPEC 4.4](../SPEC.md#44-why-the-handoff-gate-exists), [11](../SPEC.md#11-assumptions-and-known-limits)) | Relay publishes when the broker is back, up to a lease (30 s) later. Rows older than that are caught by the reconciler | planned |
| 4 | Relay dies after claim, before publish | Row has a claim but no `published_at` | Delay only | Lease expires after 30 s, another relay claims and publishes | Run: `tests/resilience/relay-crash.test.ts` (state written by SQL, see `evidence/i01-resilience.txt`) |
| 5 | Relay dies after publish, before marking published | Message is in the queue; row looks unpublished | Nothing | Relay publishes again with the same `messageId`; the consumer completes the first and finds the second finished | Run: `relay-crash.test.ts` (both copies of the message delivered, one effect). Also T3 duplicate test |
| 6 | Publish returned (unroutable) or confirm times out | The row is not marked published | Delay only | Lease expires, row becomes due, relay retries; if it was marked yet never processed, the reconciler re-sends after 60 s or more | Run for the lost-message case: `relay-crash.test.ts`. A returned publish: `tests/core/broker.test.ts` |
| 7 | Worker dies before or within the transaction | Rollback; the offer hold and any other write vanish. The work is still owed. Unacked delivery returns to the queue when the connection closes | Delay; for T3, the offer appears after restart | Broker redelivers within seconds. If the message is lost, the reconciler re-sends after 60 s or more | T3 first test (SIGKILL mid-offer, exists) |
| 8 | Worker dies after commit, before ack | Effect and `completed_at` are committed; the message is redelivered | Nothing | The consumer sees `completed_at` and acknowledges without effect | Run: T3 second test, `crash-before-ack.test.ts` (45 s wait, DLQ did not grow; 10 SIGKILL rounds). A kill exactly between commit and ack is not forced and not claimed |
| 9 | Ack fails, or retry publication fails | With D2 the worker publishes no retries; the broker holds failed messages. A failed ack closes the channel and the delivery returns, as in row 8 | Nothing | As row 8. The original row is never discarded | planned |
| 10 | Poison message or exhausted retries | After the sixth failure the message goes to `booking.dlq`. The outbox row is still not completed | The affected hold stays `held` (or seats `handoff`) until fixed | Fix the cause. The reconciler keeps re-sending with growing delay; re-drive procedure in [RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md) section 7 | Run: `tests/resilience/poison-message.test.ts` (dead-lettered by the delivery limit, then recovered) |
| 11 | RabbitMQ restarts or is down | Connection lost; unacked deliveries return | As row 3 | amqplib reconnects and the `setup` function redeclares topology and consumers; relay resumes. Persistent messages in quorum queues survive a restart; anything lost is re-sent by the reconciler | planned |
| 12 | Two workers handle the same or different work for a section | Both wait on the event lock; the second sees `completed_at` or finds nothing to allocate | Nothing wrong | Event lock, unique `work_key` and `hold_id`, `outbox.completed_at` | T2, the waitlist tests and the T3 duplicate test exist and run with both workers up, but none checks that both consumed. That check: planned |

## 2. Further cases

| # | Failure | What happens | What the user sees | Recovery | Test |
|---|---|---|---|---|---|
| 13 | Redis down | The limiter script fails; new holds get 503 and no local fallback is used. Replays, confirm, cancel and reads still work ([SPEC 7.2](../SPEC.md#72-rate-limit-r8)). `/health` reports `degraded`, `redis: down` | "Service unavailable" on creating a hold; the rest of the page works | The limiter works again when Redis returns. The window is empty after a restart, so the limit is briefly relaxed ([INFRASTRUCTURE.md](INFRASTRUCTURE.md) section 4) | planned. The health test only checks the all-up case |
| 14 | PostgreSQL restarts | In-flight requests fail with 503 (or 500 `INTERNAL_ERROR` if unclassified). Open transactions roll back; workers reject their messages for retry | Errors during the outage, then normal | Pools reconnect; committed data is intact. Delayed retry, then the reconciler, covers messages that failed meanwhile | planned |
| 15 | A process freezes (for example `SIGSTOP`) while holding the event lock | The idle transaction is ended by the server after 5 s (`idle_in_transaction_session_timeout`); a waiter gives up after 10 s (`lock_timeout`) with 503, or a worker rejects for retry | Some requests get 503 for up to about 10 s | Server-side timeouts ([SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock)). A frozen worker's connection is closed by the broker after missed heartbeats (heartbeat 15 s) and its deliveries return | Run for a frozen worker and a lock held for 12 s: `tests/resilience/frozen-worker.test.ts` |
| 16 | One API instance down | Nginx marks it failed after its first failed attempt. Until then, requests sent to it fail and `POST` is not retried; reads are retried on the other instance | A few errors (502 mapped to 503), then all traffic on the other instance | Passive detection and `fail_timeout` in Nginx; the container restart policy. Limits in [INFRASTRUCTURE.md](INFRASTRUCTURE.md) section 6 | planned |
| 17 | Broker data lost (volume deleted or queues emptied) | Queues, messages and delivery counts vanish. Outbox rows are intact | Expired holds stay `held` and gated seats unavailable until recovery | Topology is redeclared at start. Rows marked published but never completed are re-sent by the reconciler after 60 s or more, then every 120, 240 and 480 s at most.| planned |

## 3. What always holds, and what needs which service

- **Safety: never broken, whatever fails.** No seat with two owners, one active hold per user and event, no late confirm, at most one offer per waitlist entry. These rest on PostgreSQL alone, so an API, worker, Redis or broker failure cannot break them.
- **Liveness: things get done eventually.** Releasing expired seats and making offers needs PostgreSQL, RabbitMQ and one worker. While one is missing, those seats stay unavailable but are never lost, because the work is an outbox row ([SPEC section 5](../SPEC.md#5-background-work-r10)). New holds also need Redis.

## 4. Reading checks the design relies on

- A late confirm is refused by the database clock, not by the broker: `T < expires_at` inside the confirm transaction ([SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock)). Test: T2 "unblocked after the deadline" exists.
- Recovery that depends on 60 s or more (rows 5, 6, 7 when a message is lost, 10, 17) means tests for it must allow for up to about 10 minutes in the worst case. The T3 test already allows 90 s ([`tests/integration/t3-worker-crash.test.ts`](../tests/integration/t3-worker-crash.test.ts)), which covers the first re-send only.
- A message whose row was deleted, work that never succeeds, and the heartbeat: [RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md) section 8.
