# ADR 0003: Outbox with a completion marker

Status: Accepted by the owner, 2026-12-15

Decision D4 in [SPEC §2](../../SPEC.md#2-decisions-that-need-the-owners-approval).

## Context

Expiry and offers must survive a crash, and a message can arrive twice. The owner's brief lists a `processed_messages` table for duplicates.

## Options

1. A separate `processed_messages` table, written with the effect.
2. `outbox.completed_at`, written with the effect, on the same row that records the work.

## Decision

Option 2. The consumer locks the outbox row. If `completed_at` is set it stops; otherwise it applies the effect and sets `completed_at` in the same transaction, then acknowledges.

## Consequences

- One row shows "published but never processed". Lost work can be re-sent, and no dedup record blocks it ([SPEC §5](../../SPEC.md#5-background-work-r10)).
- Delivery is at-least-once. The effect happens once.
- Rows completed over 24 hours ago are deleted. A message whose row is gone is acknowledged and changes nothing.
- Tests: the relay, reconciler and consumer have their own tests in `tests/core` ([relay.test.ts](../../tests/core/relay.test.ts), [reconciler.test.ts](../../tests/core/reconciler.test.ts), [consumer.test.ts](../../tests/core/consumer.test.ts)). The duplicate check is shown by [t3-worker-crash.test.ts](../../tests/integration/t3-worker-crash.test.ts) and by `tests/resilience/relay-crash.test.ts` and `crash-before-ack.test.ts`, which ran against the real stack ([evidence](../../evidence/resilience-tests.txt)).
