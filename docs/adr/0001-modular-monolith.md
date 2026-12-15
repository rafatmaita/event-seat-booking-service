# ADR 0001: Modular monolith

Status: Proposed, awaiting owner approval

## Context

Holds, bookings, seats and the waitlist change together. A release can move seats, end a hold, queue work and decide who waits, all of which must commit or fail as one. See [SPEC §4](../../SPEC.md#4-how-correctness-is-achieved).

## Options

1. Separate booking, hold and waitlist services, each with its own data.
2. One codebase and one database, run as two kinds of process (API and worker) that share the same domain code.

## Decision

Option 2. The API and the worker are separate runtimes started from one image. Both call the same transactional use cases.

## Consequences

- One local transaction covers each change. No distributed transaction and no compensation steps.
- Extra API or worker processes are added by running more of them. They share one database.
- The database, Redis, RabbitMQ and Nginx remain single points of failure locally ([SPEC §11](../../SPEC.md#11-assumptions-and-known-limits)).
- The structure of modules is in [docs/PROJECT_STRUCTURE.md](../PROJECT_STRUCTURE.md). Rejected approaches are listed in [SPEC §12](../../SPEC.md#12-approaches-considered).
