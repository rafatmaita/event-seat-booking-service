# Project structure

The layout of the repository as built. Names, versions and the toolchain are in [SPEC.md](../SPEC.md) ([section 9](../SPEC.md#9-setup-and-topology)); the architecture is in [ARCHITECTURE.md](ARCHITECTURE.md).

The layout follows the owner's brief with three packages removed or merged, as the brief allows. It also has to fit what the tests already import.

## 1. Directories

```text
event-seat-booking-service/
├── apps/
│   ├── api/                 NestJS HTTP: controllers, DTO validation, filters, Redis limiter adapter
│   ├── worker/              relay, consumers, reconciler, repair, clean-up loops; composition root
│   └── web/                 Next.js page, components, locale files, API client
├── packages/
│   ├── booking-core/        domain rules and the transactional use cases; storage ports
│   │   └── src/             allocation.ts, fingerprint.ts must exist here (tests/unit imports them)
│   ├── contracts/           public DTO shapes, error codes, message envelope; src/user-id.ts (tests/unit imports it)
│   ├── database/            SQL migrations (first one from docs/schema.sql), seed, pool, ports implemented in SQL
│   ├── messaging/           topology, envelope validation, publisher, consumer harness
│   └── config/              validated environment, one schema per runtime
├── infrastructure/
│   ├── docker/              app.Dockerfile (API, worker, migrate) and web.Dockerfile
│   └── nginx/               gateway config
├── scripts/                 verify-clean-clone.sh; the AI session export (export-ai-session.ts, redact.ts, brief.ts, export-terms.example.json)
├── .github/workflows/       ci.yml
├── tests/
│   ├── unit/                pure rules, configuration, log redaction, Nginx and Compose files
│   ├── core/                transactional code on the Compose PostgreSQL, and the broker through a proxy
│   ├── integration/         through the gateway: T1 to T5, schema, holds, waitlist, error contract
│   ├── resilience/          slow tests that stop, pause or kill containers (own config, not in `npm test`)
│   ├── e2e/                 Playwright against the page on port 3000
│   ├── load/                the load script (run.ts), its report and its database checks
│   ├── support/             HTTP, database, broker and worker helpers; global setup
│   └── invariants.sql
├── docs/                    support documents, schema.sql, adr/, ai-session/ (the exported AI sessions)
├── evidence/                real run output only, and README.md, the index of it
├── compose.yaml             must be in the repository root
├── .env.example, package.json, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.base.json
├── vitest.config.ts, vitest.resilience.config.ts
└── README.md, DESIGN.md, SPEC.md, PLAN.md, TASKS.md, REQUIREMENTS.md
```

Why `compose.yaml` is in the root: `tests/support/workers.ts` runs `docker compose kill worker-1` from the working directory the tests start in. `worker-1` and `worker-2` therefore must be two services, not replicas of one.

### Dropped or merged, compared with the brief

| Brief | Decision | Reason |
|---|---|---|
| `packages/observability` | Dropped | Logging is `nestjs-pino` in the API and plain Pino in the worker; correlation ids travel in the message envelope. A shared package would hold a few lines |
| `tests/concurrency` | Dropped | T1 to T5 are in `tests/integration`, where they already are |
| `docs/diagrams`, `docs/runbooks` | Dropped | Diagrams are Mermaid inside each document; runbook steps sit in [INFRASTRUCTURE.md](INFRASTRUCTURE.md) and [RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md) |
| `.github/workflows` | Kept: one `ci.yml` | Local commands work without it; CI runs the same commands |

`packages/config` is kept because the API, the worker and the migration job each need the same validated variables. If it stays under about 100 lines, merge it into `packages/contracts`.

## 2. Import paths the tests fix

| Test file | Imports | Consequence |
|---|---|---|
| `tests/unit/allocation.test.ts` | `packages/booking-core/src/allocation.js` exports `allocateSeats`, type `SeatPosition` | Pure function, no I/O. Behaviour: the unit test itself |
| `tests/unit/request-rules.test.ts` | `packages/booking-core/src/fingerprint.js` exports `fingerprint`; `packages/contracts/src/user-id.js` exports `parseUserId` | Same: pure, no framework imports |

The `.js` suffix is for ESM; the source files are `.ts`. Tests import by relative path into `src/`, so these three files must stay at exactly these paths whatever the package `exports` say.

`vitest.config.ts` picks up unit tests from `tests/unit/**` and from `packages/**/*.test.ts`. It does not include `apps/**`. Pure logic that deserves a unit test therefore belongs in a package, or the config must change.

## 3. Import rules

| From | May import | Must not import |
|---|---|---|
| `packages/contracts` | nothing in the repository | anything with I/O; Node-only modules (so the web page can use it) |
| `packages/config` | nothing in the repository | anything else |
| `packages/booking-core` | `contracts` | `database`, `messaging`, `apps/*`, NestJS, Prisma, `pg`, `amqplib`, `ioredis`, `fetch` |
| `packages/database` | `booking-core` (to implement its ports), `contracts` | `messaging`, `apps/*` |
| `packages/messaging` | `contracts` | `database`, `booking-core`, `apps/*` |
| `apps/api` | `booking-core`, `database`, `contracts`, `config` | `messaging`, `apps/worker` |
| `apps/worker` | all packages | `apps/api` |
| `apps/web` | `contracts` | every other package; any server-side module or secret |

- Packages never import a composition root. Nothing imports `apps/*` except that app's own tests.
- `OutboxPort` (claim due rows, mark published, record a failure) is defined in `contracts` (`src/work-envelope.ts`); `database` implements it in SQL and `messaging` only uses it. Completing work goes through the transaction port. This keeps the broker code free of storage code and the reverse.
- Use cases receive a transaction object with named operations, not a generic repository, so the lock order of [SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock) stays visible in the use case.
- No HTTP, Redis or AMQP call inside a use case that holds a database transaction ([SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock)).
- `now()` and `CURRENT_TIMESTAMP` do not appear in any SQL in `packages/database` (same section). `tests/unit/forbidden-code.test.ts` fails if `now()`, `CURRENT_TIMESTAMP` or `.nack(` appears in the source of an app or package; it runs in `npm test` and in CI.
- No circular imports. No tool checks this; it was not measured.

## 4. Naming

- Workspace names `@booking/<package>`.
- Files in kebab-case; one use case per file under `booking-core/src/use-cases/` 
- Environment variable names are listed in [INFRASTRUCTURE.md](INFRASTRUCTURE.md); only `packages/config` reads `process.env`.
