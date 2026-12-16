# ADR 0005: Waitlist handoff gate

Status: Accepted by the owner, 2026-12-15

## Context

A cancels seat D-1-1 while W waits for it. Before the worker runs, stranger S requests it and gets it. R7 says released seats go to the waitlist first. Detail: [SPEC §4.4](../../SPEC.md#44-why-the-handoff-gate-exists).

## Options

1. No gate: the worker serves the waitlist when it runs.
2. Pause all sales in the section.
3. Mark only the released seats as `handoff` while the section has waiting entries.

## Decision

Option 3. The release sets the seats to `handoff` and writes an allocation work item in the same transaction. Users see a `handoff` seat as `held`. Leftover `handoff` seats become `free` when allocation ends.

## Consequences

- S receives 409 on the released seat. The gate covers only released seats, and only while someone waits.
- The cancelling user loses the seats at once (R6).
- While RabbitMQ is down, gated seats stay unavailable until it returns. SPEC prefers that to breaking R7.
- The repair loop writes missing allocation work.
- A model run showed the stranger winning without the gate ([evidence/phase0-design-probe.txt](../../evidence/phase0-design-probe.txt)); the application test `a stranger cannot take a released seat before the waitlist is served` ([waitlist.test.ts](../../tests/integration/waitlist.test.ts)) passes against the real stack.
