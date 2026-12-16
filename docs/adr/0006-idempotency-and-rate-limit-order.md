# ADR 0006: Idempotency and rate limit order

Status: Accepted by the owner, 2026-12-15

Decision D3 in [SPEC §2](../../SPEC.md#2-decisions-that-need-the-owners-approval).

## Context

R8 says every hold request counts. R9 says a replay returns the first response and changes nothing. Applied literally, a promised replay could become a 429.

## Options

1. Limit replays too.
2. Store the 429 as the first response of its key.
3. Answer from a stored record before the limiter; never store a 429.

## Decision

Option 3 ([SPEC §7.3](../../SPEC.md#73-order-of-checks-on-post-holds-and-the-r8r9-conflict-d3)). A replay, or the 422 that protects a stored record, uses no slot. A 429 is not stored. The limiter member is derived from the key, so parallel copies of one request take one slot.

## Consequences

- Retrying with the same key after `Retry-After` works. Under option 2 it would return 429 for 24 hours.
- A client can send unlimited replays or 422 requests. Each is one primary-key read and cannot change a seat.
- If Redis is down, new holds get 503; replays, confirm, cancel and reads still work.
- The T5 tests `decision D3: replays are free, and a 429 is not remembered` and `parallel copies of one request share one rate limit slot` ([t5-idempotency.test.ts](../../tests/integration/t5-idempotency.test.ts)) pass against the real stack ([evidence/integration-tests.txt](../../evidence/integration-tests.txt)).
