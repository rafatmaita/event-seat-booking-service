# ADR 0008: Vitest

Status: Accepted by the owner, 2026-12-15

Decision D1 in [SPEC §2](../../SPEC.md#2-decisions-that-need-the-owners-approval).

## Context

The owner's brief says Jest. SPEC §2 reports that NestJS 12 is ESM-only.

## Options

1. Jest with default settings.
2. Jest with `--experimental-vm-modules`, which the brief discourages.
3. Vitest 5.1.2.

## Decision

Option 3. In a [recorded trial](../../evidence/phase0-test-runner-trial.txt) on Node 24.21, Jest loaded NestJS 12 only with the experimental flag, in both its CommonJS and ESM configurations. Vitest passed with no flag.

## Consequences

- The tests use only functions Jest also has (`describe`, `it`, `it.each`, `expect`, before and after hooks). Changing back means new imports and a rewritten `vitest.config.ts`.
- [vitest.config.ts](../../vitest.config.ts) has three projects: `unit`, `core` and `integration`. The `core` and `integration` projects run files one at a time; for `integration` the reason is that T3 restarts the shared workers.
- If the owner insists on Jest, the experimental flag is the cost.
