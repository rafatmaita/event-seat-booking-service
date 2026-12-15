# ADR 0010: Optional tooling

Status: Accepted by the owner, 2026-12-15

## Context

Time is limited. [SPEC §1](../../SPEC.md#1-goal-and-scope) says optional tooling is dropped before R1, R5, R7, R8, R10 and T1 to T5.

## Options

1. Add every useful tool: agent skills, observability, CI, browser tests.
2. Add only what the required work needs, and list the rest as optional.

## Decision

Option 2. Candidate agent skills are reviewed in [docs/SKILLS.md](../SKILLS.md); five are recommended and none is installed. An observability profile (Prometheus, Grafana, OpenTelemetry) and a CI workflow are optional and come after core work. Default startup must not depend on any of them. Browser tests are recommended but not required.

## Consequences

- A missed optional item is disclosed in the README, not hidden.
- Metrics and alerts for production are described in DESIGN.md. They are not presented as implemented unless they are.
- Optional items can be dropped without touching a Critical row of [REQUIREMENTS.md](../../REQUIREMENTS.md).
