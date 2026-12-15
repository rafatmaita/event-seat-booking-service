# ADR 0009: Prisma version

Status: Accepted by the owner, 2026-12-15

Decision D5 in [SPEC §2](../../SPEC.md#2-decisions-that-need-the-owners-approval).

## Context

The owner's brief recommends Prisma, with parameterized raw SQL for locks and custom constraints. SPEC §2 reports that npm's `latest` tag points to 8.0.0-rc.43, a release candidate with a different transaction API.

## Options

1. Prisma at `latest`.
2. Prisma pinned to 7.10.1 with `@prisma/adapter-pg` 7.10.1.
3. Drop Prisma for `pg` alone.

## Decision

Option 2. Pin exactly, without `^` or `~`. Prisma never creates or changes tables; the SQL migration is the source of truth ([docs/DATABASE_DESIGN.md](../DATABASE_DESIGN.md) section 7).

## Consequences

- Install does not pick up a release candidate by accident. This was a near miss recorded in [docs/AI_MISTAKES.md](../AI_MISTAKES.md).
- Moving to version 8 later is a separate task after its release.
- Seat and hold transactions rely on raw SQL for the event lock and the clock either way.
- The check of the `latest` tag dates from 2026-12-15 and is not in `evidence/`.
