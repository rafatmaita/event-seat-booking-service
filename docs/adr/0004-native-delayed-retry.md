# ADR 0004: Native delayed retry

Status: Proposed, awaiting owner approval

Decision D2 in [SPEC §2](../../SPEC.md#2-decisions-that-need-the-owners-approval).

## Context

Transient failures need a delay before the next attempt. The owner's brief proposes `holds.retry` and `waitlist.retry` queues.

## Options

1. Retry queues and a dead-letter loop.
2. RabbitMQ's built-in delayed retry on quorum queues (4.3 and later).

## Decision

Option 2, as SPEC §2 recommends, because RabbitMQ's documentation prefers it and a dead-letter retry loop can lose messages with default settings. Settings are in [SPEC §5](../../SPEC.md#5-background-work-r10): delays from 2 s to 10 s and a delivery limit of 5, about 30 s in total. Consumers use `basic.reject` with requeue, never `nack`, because since 4.3 a requeued `nack` does not count towards the limit.

## Consequences

- Two fewer queues and no retry topology to maintain.
- Needs RabbitMQ 4.3 or later.
- It has not been run against a broker. The first real run is the check.
- After the limit the message goes to the dead-letter queue. The work stays in `outbox`, and the reconciler re-sends it.
