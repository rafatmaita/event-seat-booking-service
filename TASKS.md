# Event Seat Booking Service: Implementation Tasks

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development or superpowers:executing-plans to carry out this plan task by task. Steps use checkboxes for tracking.

**Goal:** Build the seat booking service in [SPEC.md](SPEC.md) and prove with T1–T5 and a load run that it stays correct under concurrency and worker crashes.

**Architecture:** Two NestJS API instances and two worker processes share one transactional core. PostgreSQL owns every seat and every piece of due work; each state change takes one event lock and then reads the database clock. RabbitMQ only delivers work recorded in an outbox table, and Redis only counts hold requests.

**Spec:** [SPEC.md](SPEC.md), with the exact DDL in [docs/schema.sql](docs/schema.sql). Read both before any task. If this file disagrees with SPEC.md, SPEC.md wins. Schedule, gates and risks: [PLAN.md](PLAN.md).

**State today:** built and tested through K05. K03 (monitoring) was cut; L01 (documents) and L02 (evidence index, AI session export) are done, L03 remains. The status of each task is in its heading, and each rule is traced to its tests and evidence in [REQUIREMENTS.md](REQUIREMENTS.md). Real run output is in [evidence/](evidence/). Nothing is `verified` in the sense of the legend below, because the reviews were made by AI and no human has reviewed the code.

## Global constraints

Every task includes these.

- **Gate:** no task after A02 starts before the owner's approval is recorded.
- **Versions** are pinned exactly, without `^` or `~`, as listed in SPEC [§9](SPEC.md#9-setup-and-topology): Node 24.24.0, pnpm 12.29.0, TypeScript 6.0.3, NestJS 12.7.0, `@nestjs/swagger` 12.1.3, Prisma and `@prisma/adapter-pg` 7.10.1, `pg` 8.23.1, `amqplib` 2.4.4, `ioredis` 6.2.0, Next.js 16.5.1, React 19.3.1, `nestjs-pino` 5.3.2, Vitest 5.1.2, Playwright 1.66.0, ESLint 10.17.0, Prettier 3.10.3. Images: `postgres:18.7-alpine3.24`, `redis:8.6.10-alpine3.23`, `rabbitmq:4.3.9-alpine`, `nginx:1.30.9-alpine3.24`, `node:24.24.0-alpine3.24`.
- A package SPEC does not list (a peer dependency, a type package, `typescript-eslint`) is added only when needed, pinned to the exact version installed, and named in the commit message. Check library APIs in the documentation of the pinned major version first, not from memory. For Prisma that is version 7 (`prisma.$transaction` with `maxWait`, `timeout` and `isolationLevel`); its current site describes version 8, whose transaction API differs.
- **Clock:** `now()`, `CURRENT_TIMESTAMP` and the Node.js clock are forbidden in transactions that change state. Take the event lock, then read `clock_timestamp()` in its own statement (SPEC [§4.1](SPEC.md#41-one-lock-then-the-clock)).
- **Lock order:** idempotency key, event row, clock, then everything else. No HTTP, Redis or AMQP call inside a transaction.
- **Broker failures:** `reject(message, true)`, never `nack` (SPEC [§5](SPEC.md#5-background-work-r10)).
- **Business errors are return values, not exceptions.** A 409 can commit real work (an overdue hold released, a stored idempotency record), so it must not roll back.
- **Database times stay text in TypeScript** until they are put into a response. A JavaScript `Date` drops microseconds, which breaks comparisons with `expires_at` and `claimed_until`.
- **One connection per transaction.** Code inside a transaction uses only its `Tx`, never the pool; otherwise waiting requests can use up the pool and block the lock holder (SPEC §4.1).
- **Outbox updates outside the event lock** (relay, reconciler, clean-up) change one row per transaction, or lock rows with `SKIP LOCKED` first (SPEC §4.1).
- No ORM schema sync. Tables change only through versioned SQL migrations.
- No fault-injection endpoint, test flag or shortened hold time in production code.
- Strict TypeScript, no unchecked `any`, SQL values always as parameters.
- Logs never contain user names, idempotency keys or request bodies.
- Existing tests are the contract. Never weaken, skip or delay one to make it green. If one seems wrong, stop and report it.
- Write the failing test first and see it fail. One commit per task, with the message given. Do not rewrite history.
- **Never push, publish or submit.** Only the owner does that (L03).
- Record each real AI mistake in [docs/AI_MISTAKES.md](docs/AI_MISTAKES.md) when it is found, not at the end.

## Status legend

| Status | Meaning |
|---|---|
| planned | Not started |
| in progress | Someone is working on it |
| implemented | Files are written; the task's checks have not all been run |
| tested | The task's checks ran and gave the expected result |
| verified | Tested, reviewed by someone other than its author, and evidence saved |
| blocked | Cannot continue; the reason is written in the task |
| skipped | Left out on purpose; the reason is written here and in the README |

## Review focus

The five inputs that no existing test covers and that are most likely to hurt someone. Each has a test in the named task.

1. **A body that is not JSON, or is larger than 16 KB.** The user expects a clear error in the standard shape, not an HTML page or a 500. Test in **G02**.
2. **A viewer whose device clock is wrong.** The countdown must follow the server, or a user loses seats with "3:00" still on screen. Test in **H02**.
3. **PostgreSQL restarts while the app is running.** Requests may fail with 503, but API and worker processes must reconnect without a restart. Test in **I02**.
4. **A message whose outbox row no longer exists** (deleted by clean-up or with a disposable event). It must be acknowledged and dropped, not retried into the DLQ. Test in **E02**.
5. **A name made of emoji.** 50 emoji are 50 characters to PostgreSQL but 100 to JavaScript's `.length`. The name must be accepted, and 51 refused. Test in **B01**.

## Order and gates

Letters group tasks by phase. **Work in the order below**, not alphabetically: the rate limiter (G01) comes before messaging, because T4 and T5 need it and do not need a worker.

| Order | Tasks | What turns green | Gate (see PLAN.md) |
|---|---|---|---|
| 1 | A01, A02 | Approval | 0 |
| 2 | B01, B02, C01 | Build, startup, seed | 1 |
| 3 | D01, D02 | **T1** | |
| 4 | D03, D04 | `holds-api` (except one waitlist case), `schema`, most of T5 | 2 |
| 5 | G01 | **T4, T5** | |
| 6 | E01, E02 | **T2** | |
| 7 | E03, F01, F02 | `waitlist`, **T3** | 3 |
| 8 | I01, G02 | Failure windows, complete API | |
| 9 | H01, H02, H03, H04, H05 | Web page and browser tests | 4 |
| 10 | I02, J01, K01, K02, K04, K05 | Outages, load report, fresh clone, audit, closing fixes, final-review fixes | 5 |
| 11 | K03 | Optional monitoring (cut) | |
| 12 | L01, L02, L03 | Documents, session export, submission package | 6 |

Task IDs have two digits (`D01`) so they cannot be confused with the decisions D1–D5 in SPEC §2.

## File map

Layout, import rules and naming: [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md). In short:

- `packages/contracts` (names, DTO types, input rules) and `packages/config` import nothing from the repository.
- `packages/booking-core` holds the rules and use cases. It states what it needs from storage as the interface `Tx` and never imports Prisma or `pg`.
- `packages/database` implements `Tx` in SQL, and holds migrations, seed, read queries and outbox SQL.
- `packages/messaging` holds topology, relay and consumer harness. It imports only `contracts`.
- `apps/worker` connects messaging to the database. `apps/api` never imports messaging.
- Tests: `tests/unit`, `core`, `integration`, `resilience`, `e2e`, `load`, `support`.

Packages are named `@booking/<folder>` and export their compiled `dist`. `allocation.ts`, `fingerprint.ts` and `user-id.ts` import nothing from the workspace, so unit tests run without a build. `contracts` must run in a browser: use `TextDecoder`, not `Buffer`.

## Commands

Root scripts, defined in B01. `UP` in the tasks means `docker compose up -d --build --wait`: the integration tests talk to containers, so rebuild before running them.

| Script | Does |
|---|---|
| `npm run build` | `tsc -b` for packages, API and worker. From C01 on it runs `prisma generate` first |
| `npm run typecheck`, `npm run lint`, `npm run format:check` | Static checks |
| `npm run test:unit` | No services needed |
| `npm run test:core` | Builds, then tests transactional code directly on the Compose PostgreSQL |
| `npm run test:integration -- <file>` | Through the gateway; needs `UP` |
| `npm run test:resilience -- <file>` | Slow tests that stop, pause or kill services; own config file, not part of `npm test` |
| `npm run test:e2e` | Playwright against `http://localhost:3000` |
| `npm test` | Builds, then unit, core and integration |
| `npm run load` | Load script |

A missing stack stops integration tests with `Services are not ready`. That is not the "expected failure" of a test; start the stack first.

---

# Phase A: planning

### A01: Specification, design, tests and plan

**Priority** P0 · **Depends on** none · **Covers** all R and T, on paper · **Status:** implemented, approved 2026-12-15

- [x] SPEC.md, `docs/schema.sql` and the design documents it links
- [x] Test suite for T1–T5, the API and the waitlist, written before the code
- [x] Design probe on PostgreSQL 18.7: [evidence/phase0-design-probe.txt](evidence/phase0-design-probe.txt)
- [x] Test self-check against a stand-in, where 67 tests passed and 1 failed because it needs RabbitMQ: [evidence/phase0-test-selfcheck.txt](evidence/phase0-test-selfcheck.txt)
- [x] TASKS.md and PLAN.md

### A02: Owner approval

**Priority** P0 · **Depends on** A01 · **Covers** SPEC §2 · **Status:** tested (approved 2026-12-15)

- [x] The owner answers D1–D5 and approves the spec and this plan.
- [x] Record the answers and date in SPEC §2, and change SPEC's status line.
- [x] If an answer differs from the recommendation, update these tasks first:

| Decision | Tasks affected |
|---|---|
| D1 test runner | B01, every test file's imports |
| D2 retry path | E01, E02, I01 |
| D3 idempotency and rate limit | D03, G01, one T5 test |
| D4 outbox as dedup record | C01, E02 |
| D5 Prisma version | C01, D01 |

- [x] Commit: `docs: record owner approval of the specification`

---

# Phase B: foundation

### B01: Workspace, strict TypeScript and shared input rules

**Priority** P0 · **Depends on** A02 · **Covers** R7, R9 (pure parts) · **Status:** tested

**Files**
- Create: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `.dockerignore`, `.env.example`
- Create: `package.json` and `tsconfig.json` in each folder of `packages/`, `apps/api`, `apps/worker`; a placeholder `src/index.ts` containing `export {};` in `packages/database`, `packages/messaging`, `apps/api` and `apps/worker`, because `tsc -b` refuses a project without source files. Later tasks replace it
- Create: `packages/contracts/src/{index,errors,seat-id,user-id,idempotency-key,http}.ts`, `packages/booking-core/src/{index,allocation,fingerprint}.ts`, `packages/config/src/{index,env,logger}.ts`
- Create: `vitest.resilience.config.ts`
- Modify: `vitest.config.ts` (add project `core`), `.gitignore` (generated Prisma client, Playwright output)
- Test: existing `tests/unit/allocation.test.ts`, `tests/unit/request-rules.test.ts`; new `tests/unit/contracts.test.ts`, `tests/unit/forbidden-code.test.ts`

**Produces**
```ts
// contracts
export const ERROR_CODES: readonly [/* every code in SPEC §6 */];
export type ErrorCode = (typeof ERROR_CODES)[number];
export const SECTIONS = ['A', 'B', 'C', 'D', 'E'] as const;
export type Section = (typeof SECTIONS)[number];
export function compareSeatIds(a: string, b: string): number;          // section, row, number; numeric
export function parseHoldBody(body: unknown): string[] | null;         // valid seat ids sorted, or null
export function parseWaitlistBody(body: unknown): { section: Section; count: number } | null;
export function parseUserId(rawHeader: string | undefined): string | null;
export function isValidIdempotencyKey(value: string): boolean;
export interface HoldResponse { holdId: string; seatIds: string[]; status: 'active'; expiresAt: string }
export interface MeResponse { activeHold: ActiveHoldDto | null; bookings: BookingDto[]; waitlist: WaitlistEntryDto[] }
export interface ActiveHoldDto { holdId: string; seatIds: string[]; expiresAt: string; fromWaitlist: boolean }
export interface BookingDto { bookingId: string; seatIds: string[]; confirmedAt: string }
export interface WaitlistEntryDto { entryId: string; section: Section; count: number; status: 'waiting' | 'offered'; position: number | null }
export interface EventResponse { id: string; name: string; startsAt: string; timezone: string; sections: Section[] }
export interface SeatDto { seatId: string; section: Section; row: number; number: number; status: 'free' | 'held' | 'booked' | 'mine' }
// times in DTOs are UTC, ISO 8601, ending in Z; ConfirmResponse, HealthResponse and ErrorResponse follow SPEC §6
// booking-core
export interface SeatPosition { seatId: string; row: number; number: number }
export interface WaitingEntry { entryId: string; count: number }
export interface SeatOffer { entryId: string; seatIds: string[] }
export function allocateSeats(available: readonly SeatPosition[], waiting: readonly WaitingEntry[]): SeatOffer[];
export function fingerprint(operation: 'hold.create' | 'hold.confirm', targetId: string, body: unknown): string;
// config
export function loadApiConfig(env: NodeJS.ProcessEnv): ApiConfig;       // throws, naming the bad variable
export function loadWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig;
```
Variable names and defaults: [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) §3. `ApiConfig` is `{ port, instanceId, databaseUrl, redisUrl, databasePoolSize, logLevel }`; `WorkerConfig` is `{ instanceId, databaseUrl, amqpUrl, databasePoolSize, prefetch, logLevel }`.

- [x] Create the workspace files and the scripts from [Commands](#commands). The root dev dependencies include `vitest`, `pg` and `amqplib`, because `tests/support` and T3 import them, and `@booking/*` as `workspace:*`. The Vitest project `core` covers `tests/core/**/*.test.ts` without the gateway check. `vitest.resilience.config.ts` covers `tests/resilience/**/*.test.ts` with the settings of `integration`. Both run files one at a time.
- [x] Put the existing files under `tests/` and all `*.md` files in `.prettierignore`, and turn off `@typescript-eslint/no-explicit-any` for `tests/**` only. Do not reformat the existing tests.
- [x] All pnpm settings go in `pnpm-workspace.yaml`. If the install stops with `ERR_PNPM_IGNORED_BUILDS`, list each named package there under `allowBuilds` as true or false. Expected: `npx pnpm@12.29.0 install --frozen-lockfile` exits 0.
- [x] Run `npm run test:unit`. Expected: both existing files fail because the modules do not exist.
- [x] Write `tests/unit/contracts.test.ts`:
  - `compareSeatIds sorts numerically`: `['B-1-1', 'A-10-1', 'A-2-10', 'A-2-9']` sorts to `['A-2-9', 'A-2-10', 'A-10-1', 'B-1-1']`.
  - `parseHoldBody sorts valid seats and refuses the rest`: `{ seatIds: ['A-2-1', 'A-1-1'] }` gives `['A-1-1', 'A-2-1']`; `null` for `null`, `[]`, seven seats, a duplicate, `A-0-1`, `A-11-1`, `A-01-1`, `a-1-1`, `[1]`.
  - `isValidIdempotencyKey accepts 1 to 255 printable ASCII characters`: true for `'k'` and 255 × `'k'`; false for `''`, 256 × `'k'`, `'a\tb'`, `'é'`.
  - `parseUserId counts an emoji as one character`: 50 × `😀`, sent as Node receives it, returns the name; 51 returns `null`.
- [x] Write `tests/unit/forbidden-code.test.ts`, which reads every `.ts` and `.sql` file under `apps/*/src`, `packages/*/src` and `packages/database/prisma`, and asserts that none matches `/(?<!\.)\bnow\(\)/i`, `/current_timestamp/i` or `/\.nack\(/`.
- [x] Implement `contracts`, `allocation.ts`, `fingerprint.ts` and `config`. Allocation policy: SPEC §4.3 "Allocate". Name decoding: SPEC §6 "Identity"; count code points, not `.length`. `fingerprint` writes object keys in sorted order and sorts `seatIds` only when it is an array of strings.
- [x] Run `npm run test:unit && npm run typecheck && npm run lint && npm run format:check`. Expected: exit 0; the 12 existing unit tests and the new ones pass.
- [x] Commit: `feat: add workspace, shared contracts and pure booking rules`

### B02: One-command stack with health and identity

**Priority** P0 · **Depends on** B01 · **Covers** SPEC §6 (identity, headers, `/health`), §9; R10 (two workers) · **Status:** tested

**Files**
- Create: `compose.yaml`, `infrastructure/docker/app.Dockerfile`, `infrastructure/nginx/nginx.conf`
- Create: `apps/api/src/{main,app.module}.ts`, `apps/api/src/http/{request-context,user-id.middleware,error.filter,api-error}.ts`, `apps/api/src/health/health.controller.ts`, `apps/api/src/redis/redis.module.ts`
- Create: `apps/worker/src/{main,heartbeat,healthcheck}.ts`
- Test: existing `holds-api.test.ts` › `identity`

**Consumes** B01 `parseUserId`, `ErrorCode`, config loaders. **Produces**
```ts
export class ApiError extends Error { constructor(status: number, code: ErrorCode, message: string, extra?: { unavailable?: string[]; retryAfterSeconds?: number }) }
export interface RequestContext { userId: string; requestId: string }   // controllers read it with @Context()
export function startHeartbeat(file: string): { beat(): void };          // worker health: docs/INFRASTRUCTURE.md §1
```

Start order, health checks, networks, volumes, Nginx rules and shutdown follow [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md). Decisions the existing tests depend on:
- Service names and host ports are those in SPEC §9 and `tests/support/env.ts`. Host port 15673 is AMQP (container port 5672), not the management page. User, password and database are all `booking`.
- Workers get `restart: "no"`. T3 kills them and must be the only one to start them again (INFRASTRUCTURE §5).
- Nginx runs **one** worker process with plain round robin, so requests alternate strictly between instances; T4 relies on that. Set `worker_connections` to 4096 for the load run.
- `UP` recreates the API containers after every code change, and Nginx looks their addresses up only when it starts. The gateway therefore depends on both APIs with `condition: service_healthy` and `restart: true`.
- `/health` uses its own `pg` pool of one connection until D01 replaces it.

- [x] Run `npm run test:integration -- holds-api`. Expected: stops with `Services are not ready`.
- [x] Write the Dockerfile (multi-stage, frozen lockfile, non-root, one image for API, worker and migrations) and `compose.yaml` with every service except `web` and `migrate`. Health checks on all services; named volumes, with the PostgreSQL volume at `/var/lib/postgresql`.
- [x] Implement `/health`, the identity check, the error filter and the headers from SPEC §6. The identity check is middleware, so it also covers paths that have no route yet; it skips `/health`, and `/docs` from G02 on.
- [x] Run `UP`, then `docker compose ps`. Expected: exit 0; two APIs, two workers, gateway, PostgreSQL, Redis and RabbitMQ all healthy.
- [x] Run `for i in 1 2 3 4; do curl -si localhost:8080/health | grep -i x-instance-id; done`. Expected: two instance ids, alternating.
- [x] Recreate both APIs without naming them: `LOG_LEVEL=debug docker compose up -d --wait`. Expected: `docker inspect -f '{{.State.StartedAt}}'` shows that the gateway restarted too, and the loop still shows two instances and no 503. Naming `api-1 api-2` would leave the gateway alone, with old addresses; then it needs `docker compose restart gateway`.
- [x] Run `curl -s -o /dev/null -w '%{http_code}' localhost:8080/me`. Expected: `400`, because the user header is missing.
- [x] Commit: `feat: start the API, workers, gateway and data services with one command`

---

# Phase C: schema and seed

### C01: Migration, seed and migrate job

**Priority** P0 · **Depends on** B02 · **Covers** R1, R2, R4, R5, R7 (constraints) · **Status:** tested

**Files**
- Create: `packages/database/prisma.config.ts`, `packages/database/prisma/schema.prisma`, `packages/database/prisma/migrations/0001_initial/migration.sql`, `packages/database/prisma/migrations/migration_lock.toml`, `packages/database/src/{index,client,seed}.ts`
- Create: `apps/api/src/events/{events.module,events.controller}.ts`, `packages/database/src/queries/{event,seat-map}.ts`
- Modify: `compose.yaml` (add `migrate`; APIs and workers wait for it to complete successfully), `package.json` (`build` and `typecheck` run `prisma generate` first), `infrastructure/docker/app.Dockerfile`
- Test: new `tests/core/seed.test.ts`; existing `holds-api.test.ts` › `seeded event`

**Produces**
```ts
export type Database = PrismaClient;                       // generated client with the pg adapter
export function createDatabase(options: { url: string; poolSize: number; applicationName: string }): Database;
export function seedSummerConcert(db: Database): Promise<void>;
export function getEvent(db: Database, eventId: string): Promise<EventResponse | null>;
export function getSeatMap(db: Database, eventId: string, viewerId: string): Promise<SeatDto[] | null>;
```

- [x] Write `tests/core/seed.test.ts`:
  - `repeating the seed changes nothing`: on `summer-concert-2027`, read all seat rows, call `seedSummerConcert` twice, read again; 500 rows, deeply equal.
  - `refuses a database that is not UTF-8`: create a temporary `SQL_ASCII` database from `template0`, run `migration.sql` in it, expect the error `database encoding must be UTF8`, and drop the database.
- [x] Run `npm run test:core -- seed`. Expected: fails, the modules do not exist.
- [x] Copy `docs/schema.sql` into the migration unchanged. Write `schema.prisma` to match it by hand; never run `migrate dev` or `db push`. Do not declare time defaults in Prisma.
- [x] Set the three timeouts from SPEC §4.1 as **connection options** in `createDatabase`. Not on the role, database or server: the tests use the same role, and T3 sits idle in a transaction for longer than 5 s. Attach an error handler to the pool so that a dropped idle connection cannot end the process.
- [x] Write the seed with `ON CONFLICT DO NOTHING`; PostgreSQL computes the start time. Add the job, the two read endpoints, and 404 `EVENT_NOT_FOUND`. Each seat status is computed in one SQL query, following SPEC §4.5.
- [x] Run `UP; echo $?`. Expected: `0`, even though `migrate` has exited. If Compose reports a failure because the one-shot job has finished, follow INFRASTRUCTURE §1 "To verify" and tell the owner, since the test setup's message names this command.
- [x] Run `npm run test:core -- seed` and `npm run test:integration -- holds-api -t "seeded event"`. Expected: pass.
- [x] Commit: `feat: add the initial migration, repeatable seed and event reads`

---

# Phase D: transactional core

### D01: Transaction, lock and clock helpers

**Priority** P0 · **Depends on** C01 · **Covers** R4, R5 (clock), R10 (work items) · **Status:** tested

**Files**
- Create: `packages/booking-core/src/{ports,result}.ts`, `packages/database/src/{transaction,tx,errors}.ts`
- Modify: `apps/api/src/http/error.filter.ts`, `apps/api/src/health/health.controller.ts`
- Test: new `tests/core/transaction.test.ts`

**Produces**
```ts
// booking-core/src/ports.ts
export type DbTime = string & { readonly __brand: 'DbTime' };            // timestamptz as text, microseconds kept
export interface LockedEvent { eventId: string; now: DbTime }
export interface Tx {
  lockIdempotencyKey(userId: string, key: string): Promise<void>;
  lockEvent(eventId: string): Promise<LockedEvent | null>;               // null: no such event
  readClock(): Promise<DbTime>;
  enqueueHoldExpiry(locked: LockedEvent, work: { holdId: string; correlationId: string | null }): Promise<void>;
  enqueueAllocation(locked: LockedEvent, work: { cause: string; section: Section; correlationId: string | null }): Promise<void>;
  completeWork(locked: LockedEvent, workKey: string): Promise<void>;
}
export type InTransaction = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
// booking-core/src/result.ts
export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string; unavailable?: string[] };
// database
export function createInTransaction(db: Database): InTransaction;
export function isTemporaryDatabaseError(error: unknown): boolean;       // timeouts, no connection, server stopping
```
Later tasks add named operations to `Tx` ("**Adds to `Tx`**") and their SQL to `packages/database/src/tx.ts`. `locked` as an argument shows that the event lock is held.

- [x] Write `tests/core/transaction.test.ts`:
  - `the clock is read after the lock is granted`: hold the lock with `lockEvent` from `tests/support/db.ts`, start a transaction that calls `tx.lockEvent`, wait 300 ms, note `clock_timestamp()`, unlock; the returned `now` is later than the noted time.
  - `a lock that cannot be obtained is a temporary error`: with the lock held for 11 s, the call rejects after about 10 s and `isTemporaryDatabaseError` is true (test timeout 20 s).
  - `work with the same key is inserted once`: two `enqueueAllocation` calls with the same cause and section leave one row with `work_key = 'waitlist.allocate:<cause>:<section>'`.
- [x] Run `npm run test:core -- transaction`. Expected: fails, functions not defined.
- [x] Implement. `tx.lockEvent` must send the exact raw text `SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE`, because T2 looks for it in `pg_stat_activity`. Set Prisma's transaction limits explicitly (`maxWait` 10 s, `timeout` 20 s): its short defaults would fail requests that are only queueing in T1. Set READ COMMITTED explicitly.
- [x] Map temporary database errors to 503 `SERVICE_UNAVAILABLE` and everything else unexpected to 500 `INTERNAL_ERROR` in the error filter.
- [x] Run the file again. Expected: pass.
- [x] Commit: `feat: add event locking, database clock and work items`

### D02: Create a hold (T1)

**Priority** P0 · **Depends on** D01 · **Covers** R1, R2, R3, R4; **T1** · **Status:** tested

**Files**
- Create: `packages/booking-core/src/use-cases/{place-hold,create-hold,release-hold}.ts`, `apps/api/src/holds/{holds.module,holds.controller,responses}.ts`
- Modify: `packages/booking-core/src/{ports,result}.ts`, `packages/database/src/tx.ts`
- Test: existing `t1-same-seat.test.ts`, `holds-api.test.ts` › `creating a hold`; new `tests/core/release.test.ts`

**Consumes** D01 `Tx`, B01 `parseHoldBody`. **Produces**
```ts
export interface HoldView { holdId: string; seatIds: string[]; expiresAt: DbTime }
export function placeHold(tx: Tx, locked: LockedEvent, hold: { userId: string; seatIds: string[]; waitlistEntryId: string | null; correlationId: string | null }): Promise<HoldView>;
export function createHold(tx: Tx, input: { eventId: string; userId: string; seatIds: string[]; correlationId: string }): Promise<Result<HoldView>>;
export function releaseHold(tx: Tx, locked: LockedEvent, hold: { holdId: string; userId: string }, to: 'cancelled' | 'expired', correlationId: string | null): Promise<void>;
// Adds to Tx
findActiveHold(locked: LockedEvent, userId: string): Promise<{ holdId: string; overdue: boolean } | null>;
findUnavailableSeats(locked: LockedEvent, seatIds: string[]): Promise<string[]>;
insertHold(locked: LockedEvent, hold: { userId: string; seatIds: string[]; waitlistEntryId: string | null }): Promise<HoldView>;
releaseSeats(locked: LockedEvent, holdId: string): Promise<Section[]>;    // returns the sections whose seats became handoff
endHold(locked: LockedEvent, holdId: string, to: 'cancelled' | 'expired'): Promise<void>;
findWaitingSections(locked: LockedEvent, userId: string): Promise<Section[]>;
// booking-core/src/result.ts
export interface StoredResponse { status: number; body: string }          // the exact text sent to the client
// apps/api
export function toResponse<T>(result: Result<T>, success: (value: T) => { status: number; body: unknown }): StoredResponse;
```

- [x] Write `tests/core/release.test.ts`, calling the functions directly in a transaction. Assert inside that transaction and roll it back. Never commit: from F02 on, live workers would process the `handoff` seats before the assertions run.
  - `seats go to handoff only in sections where someone waits`: a hold on `A-1-1` and `B-1-1`, one waiting entry in A inserted by SQL; after `releaseHold`, `A-1-1` is `handoff`, `B-1-1` is `free`, the hold is final, its expiry work is complete, and there is exactly one allocation item, for section A.
  - `the ended hold's owner is reconsidered where they still wait`: the owner holds `A-1-1` and waits in C; after release there is an allocation item for C.
- [x] `UP`, then run `npm run test:integration -- t1-same-seat`. Expected: fails with 404, the route does not exist.
- [x] Implement `tx.insertHold` in this order: hold, `hold_seats`, then one `UPDATE seats`. The foreign keys need this order, and T3 freezes the worker between the first and third statements. `placeHold` calls it and then enqueues the expiry work. Take no explicit row locks on `seats`.
- [x] Implement `releaseHold` completely now, including handoff and Recheck (SPEC §4.3); later tasks only call it.
- [x] Implement `createHold` and the controller. Parse JSON with `strict: false`, so a `null` body reaches validation. Put `unavailable` in both places SPEC §6 names.
- [x] Run `npm run test:core -- release`, `UP`, then `npm run test:integration -- t1-same-seat`. Expected: pass; T1 shows one 201 and 199 × 409 from two instances.
- [x] Run `npm run test:integration -- holds-api -t "creating a hold"`. Expected: every case passes except those that need `GET /me` (D04); list them in the commit body.
- [x] Commit: `feat: create holds atomically and release overdue ones`

### D03: Idempotency records

**Priority** P0 · **Depends on** D02 · **Covers** R9; T5 (hold part) · **Status:** tested

**Files**
- Create: `packages/booking-core/src/idempotency.ts`, `packages/database/src/queries/stored-response.ts`
- Modify: `apps/api/src/holds/holds.controller.ts`
- Modify: `packages/booking-core/src/ports.ts`, `packages/database/src/tx.ts`
- Test: existing `t5-idempotency.test.ts`; new `tests/integration/idempotency-rules.test.ts`

**Produces**
```ts
export interface IdempotentRequest { userId: string; key: string; fingerprint: string }
export type Lookup = { found: false } | { found: true; matches: false } | { found: true; matches: true; response: StoredResponse };
export function findStoredResponse(db: Database, request: IdempotentRequest): Promise<Lookup>;       // database; ignores expired records
export function runIdempotent(inTransaction: InTransaction, request: IdempotentRequest | null, work: (tx: Tx) => Promise<StoredResponse>): Promise<StoredResponse | 'key-reused'>;
// Adds to Tx
findStoredResponse(request: IdempotentRequest): Promise<Lookup>;
storeResponse(request: IdempotentRequest, response: StoredResponse, now: DbTime): Promise<void>;
```
The lookup runs first without a lock (step 2 of SPEC §7.3) and again inside `runIdempotent` after the key lock.

- [x] Write `tests/integration/idempotency-rules.test.ts`:
  - `a key is usable again after 24 hours`: hold with a key, make that hold overdue with `expireIn(holdId, 0)` (the cancel endpoint comes in D04; a new hold releases an overdue one itself), move `created_at` and `expires_at` of the record back 24 hours by SQL; the same request now returns 201 with a different `holdId`, and one record remains.
  - `a malformed key is 400 and nothing is stored`: 256 characters, and a key containing `é`; code `INVALID_REQUEST`; no record and no hold for the user.
  - `two users can use the same key`: both get 201, with different holds.
  - `a server error is not stored`: hold the event lock for 11 s; the request with a key returns 503, no record exists, and the retry with the same key returns 201.
- [x] `UP`, run `npm run test:integration -- idempotency-rules`. Expected: fails; keys are ignored.
- [x] Implement. Take the record's times from `readClock` after the key lock: a stored 400 never reaches the event lock. An expired record is overwritten in place.
- [x] Run that file and `npm run test:integration -- t5-idempotency`. Expected: new file passes. In T5, the cases that use cancel, confirm or the rate limit still fail; D04 and G01 complete them.
- [x] Commit: `feat: store and replay idempotent hold responses`

### D04: Confirm, cancel and the user's own view

**Priority** P0 · **Depends on** D03 · **Covers** R5, R6, R9 (confirm) · **Status:** tested

**Files**
- Create: `packages/booking-core/src/use-cases/{confirm-hold,cancel-hold}.ts`, `packages/database/src/queries/me.ts`, `apps/api/src/me/me.controller.ts`
- Modify: `apps/api/src/holds/holds.controller.ts`
- Modify: `packages/booking-core/src/ports.ts`, `packages/database/src/tx.ts`
- Test: existing `holds-api.test.ts`, `schema.test.ts`, `t5-idempotency.test.ts`; new `tests/core/deadline.test.ts`, `tests/integration/me.test.ts`

**Produces**
```ts
export type HoldStatus = 'active' | 'confirmed' | 'expired' | 'cancelled';
export function confirmHold(tx: Tx, input: { holdId: string; userId: string; correlationId: string }): Promise<Result<{ bookingId: string; seatIds: string[] }>>;
export function confirmLockedHold(tx: Tx, locked: LockedEvent, input: { holdId: string; userId: string; correlationId: string }): Promise<Result<{ bookingId: string; seatIds: string[] }>>;
export function cancelHold(tx: Tx, input: { holdId: string; userId: string; correlationId: string }): Promise<Result<null>>;
export function getMe(db: Database, userId: string): Promise<MeResponse>;
// Adds to Tx
findHoldEvent(holdId: string): Promise<string | null>;                    // event_id never changes, so this needs no lock
readHold(locked: LockedEvent, holdId: string): Promise<{ holdId: string; userId: string; status: HoldStatus; overdue: boolean; seatIds: string[] } | null>;
bookHold(locked: LockedEvent, holdId: string): Promise<{ bookingId: string; seatIds: string[] }>;
```

- [x] Write `tests/core/deadline.test.ts`, calling `confirmLockedHold` with a chosen `now` and rolling back each time:
  - `one microsecond before the deadline succeeds`; `exactly at the deadline is HOLD_EXPIRED`; `one microsecond after is HOLD_EXPIRED`. PostgreSQL computes the three times from `expires_at`.
  - `confirming reconsiders the owner where they still wait`: the owner holds `A-1-1` and waits in C; after confirm there is one allocation item, for C, with the hold as cause.
- [x] Write `tests/integration/me.test.ts`:
  - `an overdue hold is neither active nor mine`: hold the event lock, `expireIn(holdId, 0)`; `GET /me` has `activeHold: null` and the seat map shows `held`.
  - `confirm with a key used for a hold is 422`: code `IDEMPOTENCY_KEY_REUSED`; the hold stays active.
  - `with active holds in two events, /me returns the newest` (SPEC §6).
- [x] Run `npm run test:core -- deadline` and `npm run test:integration -- me.test`. Expected: both fail.
- [x] Implement. `tx.bookHold` writes in this order: hold, booking, `booking_seats`, seats. Confirm then completes the expiry work and, because a hold has ended, writes an allocation item for every section in `findWaitingSections` with the hold as cause (SPEC §4.3 "Recheck"). Confirm passes `undefined` as the body to `fingerprint`, because the endpoint takes none. `getMe` is one SQL statement, so its three parts agree with each other. A malformed UUID is 404 and never reaches PostgreSQL.
- [x] `UP`, then run both new files, `holds-api` and `schema`. Expected: all pass except `holds-api` › `names sent as latin1 bytes stay different people`, which needs the waitlist endpoint (F01).
- [x] Run `npm run test:integration -- t5-idempotency`. Expected: only `decision D3` and `share one rate limit slot` still fail, because there is no limiter yet.
- [x] Commit: `feat: confirm and cancel holds at the database deadline`

### G01: Shared rate limiter (T4, T5)

**Priority** P0 · **Depends on** D04 · **Covers** R8, R9 (D3); **T4, T5** · **Status:** tested

**Files**
- Create: `apps/api/src/rate-limit/{rate-limit.module,hold-rate-limiter}.ts`, `apps/api/src/rate-limit/take-slot.lua.ts`
- Modify: `apps/api/src/holds/holds.controller.ts`
- Test: existing `t4-rate-limit.test.ts`, `t5-idempotency.test.ts`; new `tests/integration/rate-limit-window.test.ts`

**Produces**
```ts
export type SlotDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };
export class RateLimiterUnavailable extends Error {}
export class HoldRateLimiter { takeSlot(userId: string, idempotencyKey: string | undefined): Promise<SlotDecision> }
```

- [x] Write `tests/integration/rate-limit-window.test.ts`. It uses its own `ioredis` client (add it to the root dev dependencies):
  - `a slot frees when its minute ends, and a refused request does not use a slot`: use 10 slots, get one 429, move all scores in the user's sorted set back 61,000 (scores are milliseconds); the next hold is not 429.
  - `a 429 key can be used after the wait`: with a key refused by 429, after the same shift, the same key returns 201.
- [x] `UP`, run `npm run test:integration -- t4-rate-limit`. Expected: fails; all 15 requests pass.
- [x] Implement the script from SPEC §7.2. Redis key: `rate:hold:<userId>`. Read time with Redis `TIME` inside the script; the score is `seconds * 1000 + floor(microseconds / 1000)`. Configure `ioredis` to fail fast (no offline queue, 500 ms command timeout); an error becomes `RateLimiterUnavailable`, then 503.
- [x] Put the calls in the order of SPEC §7.3: key format, stored record, limiter, transaction.
- [x] Run `t4-rate-limit`, `t5-idempotency` and `rate-limit-window`. Expected: all pass; **T1, T4 and T5 are now green**.
- [x] Commit: `feat: limit hold requests per user across API instances`

---

# Phase E: messaging and expiry

### E01: Topology and relay

**Priority** P0 · **Depends on** G01 · **Covers** R10 · **Status:** tested

**Files**
- Create: `packages/contracts/src/work-envelope.ts`, `packages/messaging/src/{index,envelope,topology,broker,relay}.ts`, `packages/database/src/outbox.ts`
- Modify: `apps/worker/src/main.ts`
- Test: new `tests/unit/work-envelope.test.ts`, `tests/core/relay.test.ts`

**Produces**
```ts
// contracts
export type WorkType = 'hold.expire' | 'waitlist.allocate';
export interface WorkEnvelope { messageId: string; type: WorkType; schemaVersion: 1; correlationId: string | null; eventId: string; payload: { holdId: string } | { section: Section }; createdAt: string }
export interface ClaimedWork { envelope: WorkEnvelope; claim: string }     // claim: claimed_until as text
export interface OutboxPort {
  claimDue(limit: number): Promise<ClaimedWork[]>;
  markPublished(work: ClaimedWork): Promise<boolean>;                     // false: no longer our claim
  recordFailure(messageId: string, errorClass: string): Promise<void>;    // writes last_error; used from E02
}
// database
export function createOutbox(db: Database): OutboxPort;
// messaging
export function parseEnvelope(content: Buffer): WorkEnvelope | null;      // null: unknown type or version, or wrong shape
export function declareTopology(channel: ConfirmChannel): Promise<void>;
export interface Publisher { publish(envelope: WorkEnvelope): Promise<'confirmed' | 'returned'> }   // rejects if the broker is lost
export function relayOnce(outbox: OutboxPort, publisher: Publisher): Promise<number>;
```

- [x] Write `tests/unit/work-envelope.test.ts`: a valid envelope round-trips; `null` for invalid JSON, type `x`, `schemaVersion: 2`, `hold.expire` without `holdId`, `waitlist.allocate` with section `F`.
- [x] Write `tests/core/relay.test.ts`, with a fake `Publisher` and rows for a test event whose `type` and times are set by SQL. Compare only rows of that event, since live workers may be running; stop them first with `killWorkers()` and start them in `afterAll`.
  - `two relays never claim the same row`: 60 due rows, two parallel `claimDue(50)`; no id appears twice.
  - `a confirmed message is marked once`: `markPublished` is true, then false after `claimed_until` is changed by SQL.
  - `a returned or failed publish stays due`: `published_at` is null, and the row can be claimed again after its lease is moved into the past.
  - `work for the future is not claimed`.
- [x] Run both. Expected: fail, modules missing.
- [x] Implement. Select `claimed_until` as text and compare it as text cast back to `timestamptz`: through a JavaScript `Date` it would never match, and every message would be sent again every 30 s.
- [x] The relay claims nothing while the broker connection is down, so an outage does not use up leases. Confirm timeout 5 s, AMQP heartbeat 15 s ([docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) §3 and §8).
- [x] Use the queue arguments from SPEC §5. Create topology in amqplib's recovery `setup`. Start the worker heartbeat only after the first successful setup, and beat from the relay loop. The heartbeat continues during a broker outage, so workers are not reported dead while they wait.
- [x] `UP`, then run `docker compose exec rabbitmq rabbitmqctl list_queues name type arguments`. Expected: three quorum queues with the arguments from SPEC §5. If the broker refuses the delayed-retry arguments, stop: decision D2 has to be made again.
- [x] Run `npm run test:unit` and `npm run test:core -- relay`. Expected: pass.
- [x] Commit: `feat: publish due work through a confirmed relay`

### E02: Consumer and hold expiry (T2)

**Priority** P0 · **Depends on** E01 · **Covers** R4, R5, R10; **T2** · **Status:** tested

**Files**
- Create: `packages/messaging/src/consumer.ts`, `packages/booking-core/src/use-cases/expire-hold.ts`, `apps/worker/src/{handlers,handle-delivery}.ts`
- Modify: `apps/worker/src/main.ts`
- Modify: `packages/booking-core/src/ports.ts`, `packages/database/src/tx.ts`
- Test: existing `t2-confirm-vs-expiry.test.ts`; new `tests/core/handle-delivery.test.ts`

**Produces**
```ts
export type Verdict = 'ack' | 'dead-letter';
export function startConsumers(channel: ConfirmChannel, prefetch: number, handle: (content: Buffer) => Promise<Verdict>): Promise<{ stop(): Promise<void> }>;   // messaging
// apps/worker
export type WorkHandler = (tx: Tx, locked: LockedEvent, work: WorkEnvelope) => Promise<'done' | 'early'>;
export type WorkHandlers = Record<WorkType, WorkHandler>;
export function handleDelivery(inTransaction: InTransaction, handlers: WorkHandlers, content: Buffer): Promise<Verdict>;   // throws: retry
// booking-core
export function expireHold(tx: Tx, locked: LockedEvent, work: { holdId: string; correlationId: string | null }): Promise<'done' | 'early'>;
// Adds to Tx
lockWork(locked: LockedEvent, messageId: string): Promise<'pending' | 'completed' | 'missing'>;
completeWorkById(locked: LockedEvent, messageId: string): Promise<void>;
rescheduleExpiry(locked: LockedEvent, holdId: string): Promise<void>;
```
The consumer turns `ack` into ack, `dead-letter` into `reject(message, false)`, and an exception into `reject(message, true)`.

- [x] Write `tests/core/handle-delivery.test.ts` (workers stopped, as in E01):
  - `an early message is rescheduled, not completed`: the hold has 10 minutes left; result `ack`; the hold is active; the row has `available_at = expires_at`, and `published_at`, `claimed_until` and `completed_at` are null.
  - `the same expiry handled twice in parallel takes effect once`: overdue hold, two parallel calls; both `ack`; the hold is `expired`, its seat `free`, and there is one `completed_at`.
  - `a message whose outbox row is gone is acknowledged`: unknown `messageId`, once with an existing event and once with a deleted one; `ack`; no hold or seat changes.
  - `an unreadable message goes to the DLQ`: result `dead-letter`.
- [x] Run it, and `npm run test:integration -- t2`. Expected: both fail; in T2 no worker expires anything.
- [x] Implement in the order of SPEC §5 point 3: event lock, clock, outbox row `FOR UPDATE`, effect, `completed_at`, commit, ack. If the event or the outbox row is missing, acknowledge, log a warning and change nothing. Prefetch is 3 per queue. After a failed attempt has rolled back, `apps/worker` calls `recordFailure` and then rejects the message; a failing `recordFailure` is only logged. Until F02, `waitlist.allocate` has a handler that throws. No deployed version contains it.
- [x] On `SIGTERM`, stop consuming, finish the messages in hand, then close.
- [x] `UP`, then run `docker compose exec rabbitmq rabbitmqctl list_consumers`. Expected: two consumers on each work queue, one per worker.
- [x] Run both files. Expected: pass, **T2 green**. Save the line `T2 winners: …`. If one side won all 50, the race was not exercised: investigate before going on.
- [x] Commit: `feat: expire holds through workers exactly once`

### E03: Reconciler, repair and clean-up

**Priority** P0 · **Depends on** E02 · **Covers** R10, R7 (handoff never stuck) · **Status:** tested

**Files**
- Create: `packages/database/src/maintenance.ts`, `apps/worker/src/loops.ts`
- Modify: `apps/worker/src/main.ts`
- Test: new `tests/core/reconciler.test.ts`

**Produces**
```ts
export function resendStuckWork(db: Database): Promise<number>;
export function repairMissingWork(db: Database): Promise<number>;         // logs an error for each repair
export function cleanUp(db: Database, batchSize: number): Promise<{ idempotencyRecords: number; outboxRows: number }>;
```

- [x] Write `tests/core/reconciler.test.ts` (workers stopped; set times by SQL):
  - `work published long ago is sent again with the same id`: published 80 s ago with `resend_count` 0; after the call `published_at` is null, `resend_count` is 1 and `id` is unchanged.
  - `each re-send waits longer`: published 80 s ago with `resend_count` 1 is untouched; 150 s ago is picked.
  - `finished work is never sent again`.
  - `repair recreates lost work`: delete the expiry row of an overdue hold, and the allocation row of a `handoff` seat; one call inserts both, and a second call repairs nothing.
  - `clean-up removes only what is over`: an idempotency record expired 1 minute ago and an outbox row completed 25 hours ago are deleted; a live record, a row completed 1 hour ago and an uncompleted old row stay.
- [x] Run `npm run test:core -- reconciler`. Expected: fails, module missing.
- [x] Implement SPEC §5 points 4–6 and the three loops. Repair takes each event's lock in its own transaction, so it never holds two event locks. A loop that fails logs the error and runs again; it never ends the process.
- [x] Run the file again. Expected: pass.
- [x] Commit: `feat: re-send stuck work and clean up finished records`

---

# Phase F: waitlist

### F01: Join, leave and position

**Priority** P0 · **Depends on** E03 · **Covers** R7 (order of joining) · **Status:** tested

**Files**
- Create: `packages/booking-core/src/use-cases/{join-waitlist,leave-waitlist}.ts`, `apps/api/src/waitlist/{waitlist.module,waitlist.controller}.ts`
- Modify: `packages/database/src/queries/me.ts`
- Modify: `packages/booking-core/src/ports.ts`, `packages/database/src/tx.ts`
- Test: existing `waitlist.test.ts` › `waitlist endpoints`; new `tests/integration/waitlist-order.test.ts`

**Produces**
```ts
export interface WaitlistView { entryId: string; section: Section; count: number; status: 'waiting'; position: number }
export function joinWaitlist(tx: Tx, input: { eventId: string; userId: string; section: Section; count: number }): Promise<Result<WaitlistView>>;
export function leaveWaitlist(tx: Tx, input: { entryId: string; userId: string }): Promise<Result<null>>;
// Adds to Tx
findEntry(entryId: string): Promise<{ eventId: string; userId: string } | null>;
insertEntry(locked: LockedEvent, entry: { userId: string; section: Section; count: number }): Promise<WaitlistView | 'already-waiting'>;
cancelWaitingEntry(locked: LockedEvent, entryId: string): Promise<void>;   // no effect on an entry that is not waiting
```

- [x] Write `tests/integration/waitlist-order.test.ts`:
  - `20 people joining at once get positions 1 to 20`: the sorted positions are exactly 1–20, and they match the order of `seq`.
  - `when the first leaves, the others move up`: three entries; the first leaves; `GET /me` shows positions 1 and 2.
- [x] `UP`, run it and `npm run test:integration -- waitlist.test -t "waitlist endpoints"`. Expected: both fail with 404.
- [x] Implement under the event lock; `seq` is assigned there. Rules: SPEC §6.
- [x] Run both again, and `npm run test:integration -- holds-api`. Expected: all pass, including the case left open in D04.
- [x] Commit: `feat: join and leave the waitlist in a fixed order`

### F02: Offers, and a worker crash in the middle (T3)

**Priority** P0 · **Depends on** F01 · **Covers** R7, R10, R1, R2; **T3** · **Status:** tested

**Files**
- Create: `packages/booking-core/src/use-cases/allocate-section.ts`
- Modify: `apps/worker/src/handlers.ts`
- Modify: `packages/booking-core/src/ports.ts`, `packages/database/src/tx.ts`
- Test: existing `waitlist.test.ts`, `t3-worker-crash.test.ts`; new `tests/integration/waitlist-sections.test.ts`

**Consumes** `allocateSeats`, `placeHold`, `releaseHold`. **Produces**
```ts
export function allocateSection(tx: Tx, locked: LockedEvent, work: { section: Section; correlationId: string | null }): Promise<void>;
// Adds to Tx
findOverdueHoldsOfWaiting(locked: LockedEvent, section: Section): Promise<{ holdId: string; userId: string }[]>;
readEligibleEntries(locked: LockedEvent, section: Section): Promise<(WaitingEntry & { userId: string })[]>;   // by seq, without users who have an active hold
readAvailableSeats(locked: LockedEvent, section: Section): Promise<SeatPosition[]>;                          // free and handoff
markOffered(locked: LockedEvent, entryId: string): Promise<void>;
freeLeftoverSeats(locked: LockedEvent, section: Section): Promise<void>;
```

- [x] Write `tests/integration/waitlist-sections.test.ts`:
  - `one hold across two sections serves each section's own queue`: a hold on `A-1-1`, `B-1-1` and `C-1-1`, with waiters in A and B only; after cancel, `C-1-1` is free at once, and the two waiters are offered `A-1-1` and `B-1-1`.
  - `an offer can be confirmed, and one that lapses goes to the next person`: the first waiter's offer expires through `expireIn`; the second waiter gets the same seat and confirms with 200; the first entry stays `offered`.
- [x] `UP`, run `npm run test:integration -- waitlist`. Expected: offer tests fail; the allocation handler still throws.
- [x] Implement SPEC §4.3 "Allocate". First release overdue holds of people waiting in this section; then read eligible entries and available seats; then call `allocateSeats`. Create each offer with `placeHold`, so the offer row is written before `UPDATE seats`: T3 freezes the worker exactly there. Take no row lock on `seats` earlier.
- [x] `UP`, run `npm run test:integration -- waitlist`. Expected: all waitlist files pass.
- [x] Run `npm run test:integration -- t3-worker-crash`. Expected: both tests pass, **T3 green**. The first can take more than a minute when it needs the reconciler.
- [x] Run `npm test`. Expected: everything passes. Save the summary in `evidence/`.
- [x] Commit: `feat: offer released seats to the waitlist exactly once`

---

# Phase I (first part) and G: failure windows and the complete API

### I01: Failure windows that T1–T5 do not reach

**Priority** P0 · **Depends on** F02 · **Covers** R10, R7, R5 · **Status:** tested

**Files**
- Create: `tests/support/services.ts`, `tests/resilience/{relay-crash,poison-message,frozen-worker,crash-before-ack}.test.ts`
- Modify: source files only if a test finds a defect

**Produces** (tests only)
```ts
export const stopService: (name: string) => Promise<void>;        // docker compose stop
export const startService: (name: string) => Promise<void>;       // docker compose up -d --no-deps --wait
export const pauseServices: (names: string[]) => Promise<void>;
export const unpauseServices: (names: string[]) => Promise<void>;
```
Every file restores all services in `afterAll`, even after a failure.

- [x] `relay-crash.test.ts`. No test hook exists in the worker, so the state a dead relay leaves behind is written by SQL. The first case keeps the workers running (a dead worker would not let the 2 s lease be measured), the other two kill them first and the second holds the event lock while they start. Say so in a comment and in the evidence.
  - `died after claiming, before publishing`: overdue hold, `claimed_until` 2 s ahead, `published_at` null; start the workers; the hold expires once, after the lease ends.
  - `died after the broker confirmed, before recording it`: the same row, and the test publishes the message itself; the hold expires once, the row has one `completed_at`, and `expectNoViolations` holds.
  - `message lost after it was recorded as published`: `published_at` 80 s ago and no message; it is sent again, and `resend_count` is 1.
- [x] `poison-message.test.ts`
  - `an unknown version goes straight to the DLQ`: publish `schemaVersion: 99` with a new `messageId`; it appears in `booking.dlq` within 5 s, with death reason `rejected` (refused at its first delivery).
  - `a message that keeps failing stops after the delivery limit, then recovers`: the test locks one seat row, so each allocation attempt fails at the 10 s lock timeout; within 150 s, and later than 30 s, the message is in `booking.dlq` with death reason `delivery_limit` (`x-delivery-limit` is 5, so the sixth failed delivery is the one that dead-letters; the header shows 6); after the lock is released, the reconciler re-sends the work and the waiter gets exactly one offer. Test timeout 12 minutes.
  - Read the DLQ with `get` and put back every message that is not the test's own.
- [x] `crash-before-ack.test.ts`
  - `duplicates are acknowledged, not retried into the DLQ`: repeat T3's duplicate delivery, wait 45 s (longer than all five retry delays together), then assert that `booking.dlq` did not grow. T3 itself looks after one second, so it sees a message refused at once, but a failing handler only through `last_error`.
  - `work survives a kill at any moment`: 10 rounds; each releases seats to a waiter and kills both workers with SIGKILL, aimed at a random moment in the next 600 ms and checked against the containers' real time of death (kills that land before the release are not counted), then starts them. Each round ends with exactly one offer and no violations. Record how many kills took effect before the work was completed; a kill exactly between commit and ack cannot be forced from outside, so do not claim it.
- [x] `frozen-worker.test.ts`
  - `a frozen worker cannot block sales`: freeze an allocation on a locked seat as T3 does, pause both worker containers, release the seat; a new hold on another seat returns 201 within 10 s; after unpausing, the waiter gets one offer.
  - `a request that cannot get the lock returns 503 and changes nothing`: hold the event lock for 12 s; the hold request returns 503 `SERVICE_UNAVAILABLE`, and no hold row exists for the user.
- [x] Run `npm run test:resilience`. These test behaviour that already exists, so they may pass the first time. Prove each can fail: break the rule it covers (for example, use `nack` in place of `reject`), see it fail, restore the code, and note the result in `evidence/`.
- [x] Commit: `test: cover relay crashes, poison messages and frozen workers`

### G02: Error contract, API documentation and logs

**Priority** P1 (the error contract is P0) · **Depends on** F02 · **Covers** SPEC §6 · **Status:** tested

**Files**
- Create: `apps/api/src/openapi.ts`, `apps/api/src/logging.ts`, `packages/messaging/src/logging.ts`
- Modify: `apps/api/src/main.ts`, `apps/api/src/http/error.filter.ts`, `infrastructure/nginx/nginx.conf`
- Test: new `tests/integration/error-contract.test.ts`, `tests/unit/log-redaction.test.ts`

**Consumes** `ApiError`, the request id in `RequestContext`, `ERROR_CODES`. **Produces** no new interface.

- [x] Write `tests/integration/error-contract.test.ts`. Each case asserts the status, the code, a JSON content type, and a body with exactly `error.code` and `error.message`:
  - broken JSON `{"seatIds":[` → 400 `INVALID_REQUEST`; with an `Idempotency-Key`, no record is stored
  - a 17 KB body → 413 `PAYLOAD_TOO_LARGE`; a 2 MB body → the same, not an Nginx HTML page
  - an unknown path → 404 in the same JSON shape
  - an unknown event on both `GET` endpoints → 404 `EVENT_NOT_FOUND`
  - every response from the API has `X-Request-Id`, `X-Instance-Id` and `Cache-Control: no-store`; an error Nginx answers itself (the 2 MB body) has the first and last, but no `X-Instance-Id`
- [x] Write `tests/unit/log-redaction.test.ts`: log a request with `X-User-Id`, `Idempotency-Key` and a body through the configured logger into a memory stream; none of the three values appears, and the request id does.
- [x] Run both. Expected: fail.
- [x] Implement. Nginx's limit stays above the API's (INFRASTRUCTURE §6), and its own 413, 502 and 504 get the JSON bodies from SPEC §6 and `Cache-Control: no-store`.
- [x] Pass the request id as `correlationId` into the outbox and the worker's log lines.
- [x] Serve OpenAPI at `/docs`, covering every endpoint and error code. Like `/health`, it answers without `X-User-Id` (SPEC §6). Check: `curl -s -o /dev/null -w '%{http_code}' localhost:8080/docs` prints 200, and the JSON document lists every path in SPEC §6.
- [x] `UP`, run both files and `npm test`. Expected: pass.
- [x] Commit: `feat: complete the error contract, API docs and structured logs`

---

# Phase H: web page

All three tasks follow SPEC [§8](SPEC.md#8-web-page). Browser tests use a disposable event: `tests/e2e/fixtures.ts` creates it with `createTestEvent` and uses Playwright routing to replace `summer-concert-2027` in `/api/events/…` requests. The page itself contains no test switch. Playwright's browser is downloaded with `npx playwright install chromium`; ask the owner first.

### H01: Page shell, name, event time and live seat map

**Priority** P0 · **Depends on** G02 · **Covers** SPEC §8 (name, event, seat map, live updates) · **Status:** tested

**Files**
- Create: `apps/web/{package.json,tsconfig.json,next.config.ts}`, `apps/web/src/app/{layout,page}.tsx`, `apps/web/src/app/globals.css`, `apps/web/src/lib/{api,user-name,event-time,polling}.ts`, `apps/web/src/i18n/{index,en,ar}.ts`, `apps/web/src/components/{name-form,event-header,seat-map,connection-status}.tsx`, `infrastructure/docker/web.Dockerfile`
- Create: `tests/e2e/{playwright.config,fixtures,seat-map.spec}.ts`, `tests/unit/web-lib.test.ts`
- Modify: `compose.yaml` (add `web`)

**Produces**
```ts
export function encodeUserId(name: string): string;                       // UTF-8 bytes as a header-safe string
export function formatEventTime(startsAt: string, eventZone: string, viewerZone: string, locale: Locale): string;
export type Locale = 'en' | 'ar';
export type Messages = { readonly [K in keyof typeof en]: string };        // a missing Arabic key is a type error
export type ApiResult<T> = { ok: true; value: T } | { ok: false; code: ErrorCode | 'NETWORK'; retryAfterSeconds?: number; unavailable?: string[] };
export function createApi(userName: string): { seats(signal: AbortSignal): Promise<ApiResult<SeatDto[]>>; me(signal: AbortSignal): Promise<ApiResult<MeResponse>>; /* one method per endpoint */ };
export function createPoller(task: (signal: AbortSignal) => Promise<void>, intervalMs: number): { start(): void; stop(): void; refresh(): void };
```

- [x] Write `tests/unit/web-lib.test.ts`:
  - `formatEventTime`: `2027-06-20T17:00:00Z` seen from `Asia/Dubai` in English is exactly `Sun 20 June, 21:00 (Asia/Amman 20:00)`.
  - `encodeUserId` and `parseUserId` agree: `parseUserId(encodeUserId(name)) === name` for `سلمى`, `José` and `😀`.
  - `the poller never overlaps`: with a 3 s task and a 1 s interval under fake timers, at most one task runs at a time; `stop` aborts its signal.
- [x] Write `tests/e2e/seat-map.spec.ts`:
  - `shows 500 seats and at most 6 can be selected`
  - `a seat taken elsewhere changes within 2 seconds`: another user holds a seat through the API; the button shows "held" within 2,000 ms, without a reload.
  - `changing the name clears the old user's data`: select seats, delay the old `/me` answer by 1.5 s, change the name; neither the selection nor the old user's hold appears.
  - `goes offline and recovers`: block `/api`, see the offline notice, unblock, see it disappear.
- [x] Run `npm run test:unit` and `npm run test:e2e -- seat-map`. Expected: fail.
- [x] Implement. Show Latin digits in Arabic too, so times and seat ids look alike. Seat buttons have a text label with seat id and status.
- [x] `UP` (now with `web`), then run both again. Expected: pass.
- [x] Commit: `feat: add the web page with a live seat map`

### H02: Hold, countdown, confirm, cancel, bookings and errors

**Priority** P0 · **Depends on** H01 · **Covers** SPEC §8 (hold, bookings, errors); R5, R6, R8, R9 in the client · **Status:** tested

**Files**
- Create: `apps/web/src/components/{hold-panel,countdown,bookings-list,error-message}.tsx`, `apps/web/src/lib/{server-clock,user-action}.ts`
- Modify: `apps/web/src/app/page.tsx`, `apps/web/src/i18n/{en,ar}.ts`
- Test: `tests/e2e/hold.spec.ts`, `tests/unit/web-lib.test.ts`

**Produces**
```ts
export function createServerClock(): { observe(dateHeader: string | null, receivedAtMs: number): void; nowMs(): number };
export function createUserAction(): { key: string };   // one key per click; reused only to retry that click after a network failure
```

- [x] Add to `web-lib.test.ts`: `the server clock corrects a wrong device clock`: a device 5 minutes slow observes the server's `Date` header; `nowMs()` is within 1 s of the server.
- [x] Write `tests/e2e/hold.spec.ts`:
  - `hold, see the countdown, confirm, and find the seats under bookings`
  - `cancel frees the seats`
  - `the countdown follows the server, not the device`: set the browser clock 5 minutes slow with Playwright's clock; the countdown starts between 9:50 and 10:00.
  - `at zero the panel closes`: move the hold with `expireIn(holdId, 3000)`; the hold panel disappears within 3 s of the deadline, with the "hold expired" message.
  - `after a 429 the wait counts down`: use up the limit through the API, press Hold; a message with decreasing seconds appears and Hold is disabled until it ends.
  - `a lost answer does not create a second hold`: the first hold request reaches the server but its response is dropped; after the retry there is one hold, and both requests carried the same key.
  - `every error code has a message in both languages`: a unit test over `ERROR_CODES`.
- [x] Run `npm run test:e2e -- hold`. Expected: fails.
- [x] Implement. At zero, disable Confirm and refresh at once; the server still decides.
- [x] `UP`, run unit and `hold` tests. Expected: pass.
- [x] Commit: `feat: hold, confirm and cancel seats from the page`

### H03: Waitlist, offers and Arabic

**Priority** P0 · **Depends on** H02 · **Covers** SPEC §8 (waitlist, languages); R7 in the client · **Status:** tested

**Files**
- Create: `apps/web/src/components/{waitlist-panel,offer-notice,language-switch}.tsx`
- Modify: `apps/web/src/app/{layout,page}.tsx`, `apps/web/src/i18n/{en,ar}.ts`
- Test: `tests/e2e/{waitlist,arabic}.spec.ts`

**Consumes** `createApi`, `createPoller`, `createServerClock`, `Messages`. **Produces** no new interface.

- [x] Write `tests/e2e/waitlist.spec.ts`:
  - `join, see the position, leave`
  - `an offer appears with its own countdown`: the user waits for a held seat; its owner cancels through the API; within 5 s a notice (`role="status"`) shows the seat id and a countdown near 10:00, and Confirm books it.
- [x] Write `tests/e2e/arabic.spec.ts`:
  - `the whole page is right to left`: after the switch, `html` has `lang="ar"` and `dir="rtl"`, and keeps them after a reload.
  - `seat ids stay left to right`: the element that contains `B-4-7` has the computed direction `ltr`.
  - `no English label is left`: every visible value of the English dictionary that differs from its Arabic value is absent.
  - `a user named سلمى can hold and confirm`.
  - `the page works with the keyboard only`: select a seat, hold and confirm using Tab, Enter and Space.
- [x] Run both. Expected: fail.
- [x] Implement. Use CSS logical properties (`margin-inline-start`), not left and right.
- [x] `UP`, run `npm run test:e2e`. Expected: all pass. Save English and Arabic screenshots in `evidence/`, with invented names only.
- [x] Review the page at phone width, and with the accessibility tree. Fix what blocks use.
- [x] Commit: `feat: add waitlist offers and the Arabic layout`

### H04: Page fixes left over from the reviews

**Priority** P0 · **Depends on** H03 · **Covers** SPEC §8 · **Status:** tested

**Files**
- Modify: `apps/web/src/components/*`, `apps/web/src/i18n/{en,ar}.ts`, `apps/web/src/app/globals.css`, `apps/web/src/lib/*` as needed
- Test: `tests/e2e/*.spec.ts`, `tests/unit/web-lib.test.ts` (add cases; never weaken one)

- [x] Write failing tests for the behaviour below, and see each fail:
  - A name change stops the old user's click: the answer to a hold is lost (network failure), the user changes the name during the retry pause, and no further hold request with the old name is sent.
  - An answered failure (503 and 409) is sent exactly once.
  - Pressing "Change name" and then "Cancel" keeps the selection.
  - After a 429 the Hold button stays disabled until `Retry-After` has passed, even when another action clears the message.
  - At zero, while `/me` still returns the hold, Confirm is disabled (mock `/me` so that polling alone cannot pass the test).
  - Only the button that was pressed shows its busy text ("Holding…", "Joining…"); the others are only disabled.
  - At 375 px the seat map starts above the waitlist panel, and the Hold button is fully inside the viewport once a seat is selected, without scrolling away from the map.
- [x] Implement them at the cause.
- [x] Order of the page: event, notices, offer, hold panel, legend and seat map, selection, waitlist, bookings. The map is what people come for. On wide screens the panels may sit in a side column next to the map. At phone width the selection panel with the Hold button sticks to the bottom of the screen while at least one seat is selected; it must not cover focused elements or the last content. DOM order equals reading and tab order in both languages.
- [x] Copy:
  - Cancelled: say only that the hold is cancelled. Do not say the seats are free: with a waitlist they go to the next person. English and Arabic.
  - Arabic offer text must say the seats are held temporarily (مؤقتًا), not booked.
  - Use the Arabic comma between seat ids in Arabic sentences, and `SeatList` in the confirmed notice.
  - Show the seat map keyboard hint, which exists in both languages but is never shown. Remove unused messages (`languageLabel`).
  - Event time: keep the format SPEC §8 fixes (`Sun 20 June, 21:00 (Asia/Amman 20:00)`), but the bracketed part must never break across lines or be reordered in Arabic.
- [x] After "Leave waitlist" the keyboard focus moves to a sensible place, not to the top of the page. User names in "Booking as" are isolated with `bdi`.
- [x] Correct the comments that are wrong: STEP_MS in `server-clock.ts` (a slow answer makes the countdown run long, not short), `onZero` in `hold-panel.tsx`, `countdown.tsx` (aria), `drawnX` in `arabic.spec.ts`.
- [x] In `docs/AI_MISTAKES.md` record the confirmed H02 review findings (the page decided by itself that a hold was over; it said "expired" for seats that were booked) if they are not there. Only what really happened.
- [x] Find the cause of the failure reported once in H03 for `hold.spec.ts` "a lost answer does not create a second hold": run that test 20 times (`--repeat-each=20`) and keep the full error if it fails. If it never fails, say so; do not invent a cause and do not add retries.
- [x] `UP`, then run the full e2e suite twice, `npm test` once, typecheck, lint, format check. Expected: all pass. Retake the board screenshots in `evidence/` (both languages, both widths, invented names) and look at every one.
- [x] Commit: `fix: settle the review points of the web page`

### H05: Page fixes from the final review

**Priority** P1 · **Depends on** H04, J01 · **Covers** SPEC §8 and §9 (page) · **Status:** tested

**Files**
- Modify: `apps/web/**`, `tests/e2e/**`, `docs/AI_MISTAKES.md`, SPEC §11 (the accepted limit of web-7)

- [x] Fix every finding in the independent web audit (web-1 to web-7). Each was verified in the code first; the browser test was written first and seen to fail. For web-2 one focus rule serves the whole page: focus moves only when it was really lost, and is never taken from a person who has chosen another place. For web-7 the page sends `frame-ancestors 'none'`, `nosniff` and `Referrer-Policy: same-origin`, and SPEC §11 says why there is no full script policy.
- [x] The error copy in the sticky panel is only the answer to the last Hold, and goes away when the selection changes.
- [x] The room the page keeps above the sticky panel is the panel's measured height, so the last content is reachable in every state, including an error and six seats.
- [x] The focus move after Leave does not scroll the page away (`preventScroll` when the target is in view).
- [x] Arabic sentences use the Arabic comma between seat ids everywhere. The pinned `', '` in the Arabic-mode assertions of `tests/e2e/arabic.spec.ts` was changed to the Arabic comma for this copy change only.
- [x] Correct the stale comments in `SelectionPanel` and `SeatList`.
- [x] Make the two race-prone browser tests exact without weakening them (`Tab from the map to Hold does not scroll the page`, `a lost answer does not create a second hold`).
- [x] Retake `evidence/h04-board-*` and `evidence/h04-fix-answer-*-409` as `h05-*` with invented names, remove the replaced files, and look at every image.
- [x] Checks: `npm run test:e2e` twice, `npm test`, typecheck, lint, format check. Expected: exit 0.
- [x] Commit: `fix: settle the final review points of the web page`

---

# Phase I (second part), J and K: proof

### I02: Outages, and the recorded T1–T5 run

**Priority** P0 · **Depends on** I01, G02 · **Covers** R5, R7, R8, R9, R10; **T1–T5** evidence · **Status:** tested

**Files**
- Create: `tests/resilience/{redis-outage,broker-outage,database-restart,one-api-down,api-crash,graceful-shutdown}.test.ts`, `evidence/integration-tests.txt`, `evidence/resilience-tests.txt`

**Consumes** `tests/support/services.ts` from I01. **Produces** evidence files.

- [x] `redis-outage.test.ts`: create a hold with a key, stop `redis`; then a new hold is 503 `SERVICE_UNAVAILABLE`, the replay with the key is the identical 201, reads, confirm and cancel work, and `/health` is 200 with `degraded` and `redis: "down"`. Start `redis`; new holds succeed within 10 s.
- [x] `broker-outage.test.ts`: stop `rabbitmq`; hold, confirm and cancel still work; an overdue hold is refused on confirm with `HOLD_EXPIRED` while its seat stays `held`; a seat released to a waiter stays `held` for others. Start `rabbitmq`; within 90 s the overdue seat is free and the waiter has exactly one offer, with no worker restarted (compare `docker inspect` start times).
- [x] `database-restart.test.ts`: send requests continuously while `docker compose restart postgres` runs; every answer during the restart is 503 or a normal result, never 500; requests succeed again within 30 s; the start times of the API and worker containers are unchanged.
- [x] `one-api-down.test.ts`: stop `api-1`; 20 users each hold a different seat; every answer is 201 or 503, and every user has at most one hold; start it again and both instance ids reappear. With both APIs stopped, the gateway answers 503 `SERVICE_UNAVAILABLE` as JSON.
- [x] `api-crash.test.ts`:
  - `a keyed request survives an API crash`: hold the event lock, send a hold with a key, SIGKILL both APIs, unlock, start them; the retry with the same key is 201 and the user has exactly one hold.
  - `a lost response is replayed`: after a committed hold with a key, kill and start both APIs; the retry has the identical status and body.
- [x] `graceful-shutdown.test.ts`: `docker compose stop worker-1 worker-2` while allocations are pending; both exit with code 0 within the grace period; after a start, every item completes once and there are no violations.
- [x] Run `npm run test:resilience`. Expected: pass. Fix causes, not tests. For each new test that passed the first time, show it can fail, as in I01. Every new test file was shown to fail with a mutation (13 mutations in all, see `evidence/resilience-tests.txt`).
- [x] Run `UP`, `npm test` and `npm run test:resilience` once more. Save the output of each with date, machine, versions and exit code in the two evidence files. Remove user names and local paths, and say that you did.
- [x] Commit: `test: cover outages and record the T1-T5 run`

### J01: Load script and measured run

**Priority** P0 · **Depends on** F02, G02 · **Covers** R1 at load; SPEC §10 "Load" · **Status:** tested

**Files**
- Create: `tests/load/{run,report,verify}.ts`, `evidence/load-test-results.txt`
- Modify: `package.json` (`load`)
- Test: `tests/unit/load-report.test.ts`

Node 24 runs the script's TypeScript directly, so it needs no build and no extra dependency; its local imports end in `.ts`.

**Produces**
```ts
export interface RequestSample { operation: 'seats' | 'hold' | 'confirm'; status: number | null; code: string | null; ms: number }   // null status: network error
export interface DatabaseCheck { seatsBooked: number; doubleBookings: number; violations: { violation: string; detail: string }[]; confirmedWithoutBooking: number }
export interface LoadRun { users: number; startWindowMs: number; samples: RequestSample[]; totalMs: number }
export function percentile(values: readonly number[], p: number): number;   // nearest rank
export function formatReport(run: LoadRun, check: DatabaseCheck): string;
export function verify(db: pg.Pool, eventId: string, confirmedBookingIds: string[]): Promise<DatabaseCheck>;
```

- [x] Write `tests/unit/load-report.test.ts`: `percentile` of 1–100 at 95 is 95, and of one value is that value; `formatReport` prints exactly these labels, in this order, one per line:

```text
Simulated users: <measured>
User start window: <measured>
Total HTTP requests: <measured>
Successful holds: <measured>
Successful confirmations: <measured>
Seats booked: <database count>
Double bookings found: <direct SQL invariant result>
Failed requests by error code: <actual breakdown>
HTTP status distribution: <actual breakdown>
p95 response time: <measured ms; all requests>
Total run time: <measured seconds>
```

- [x] Run `npm run test:unit -- load-report`. Expected: fails.
- [x] Implement the workload. Create a new event `load-<uuid>` with 500 seats by SQL; that and the final check are the only direct database access. Start 1,000 users with new names at random moments within a 10 s window (`--window <seconds>`, at most 60). Each user fetches the seat map, picks 1–4 random free seats, sends one hold and confirms it if it gets 201. No retry and no second choice. Print the random seed; `--seed` repeats the choices.
- [x] A user who finds no free seat sends no hold request. Print that count on the error stream, not in the report.
- [x] Check by SQL after the run: seats with more than one `booking_seats` row; `tests/invariants.sql` with the run's event; booked seats in `seats` equal rows in `booking_seats`, at most 500; every confirmed answer has its booking. Exit 1 on a violation, a mismatch, a network error or a 5xx; 409 and 429 are normal results.
- [x] `--event <id>` uses an existing event and refuses `summer-concert-2027` unless `--allow-seeded` is also given.
- [x] Run `UP`, then `npm run load` three times. Expected: exit 0 each time and zero double bookings. During one run, record `docker stats`, waiting locks from `pg_stat_activity`, and queue depth. Save `EXPLAIN (ANALYZE, BUFFERS)` for the queries listed in [docs/PERFORMANCE_STRATEGY.md](docs/PERFORMANCE_STRATEGY.md) §4.
- [x] Save the full, unedited output of all three runs in the evidence file, with machine, Docker limits, versions, window and seed. Compare p95 with SPEC §10 and report the result even if the target is missed.
- [x] Tune only a bottleneck that the measurements show. Then repeat the load run and `npm test`, and keep both results.
- [x] Commit: `feat: add the load script and measured results`

### K01: Fresh clone and restart

**Priority** P0 · **Depends on** H03, I02, J01 · **Covers** SPEC §9, §10 "Setup" · **Status:** tested

**Files**
- Create: `scripts/verify-clean-clone.sh`, `evidence/clean-clone.txt`

**Consumes** the committed repository only. **Produces** evidence.

- [x] Write the script. It clones the committed repository into a new temporary directory, uses its own Compose project name and volumes, and refuses to start while the fixed host ports are busy. It must never touch the volumes of another project. Set the name with `export COMPOSE_PROJECT_NAME=...` at the top, not with `-p`: the tests run plain `docker compose kill` and must reach the same project. Written. The clone gets its own image names through `APP_IMAGE` and `WEB_IMAGE`, which `compose.yaml` now accepts (the old names are the defaults); the fixed names would have replaced the development images.
- [x] It checks, and stops at the first failure: `docker compose up -d --wait` exits 0 with no `.env`; the database has 500 free seats; `http://localhost:8080/health` is `ok` with two instance ids; `http://localhost:3000` returns 200; two workers are healthy.
- [x] It then books one seat, runs `docker compose down` and `up` again without removing volumes, and checks that the booking is still there with 499 free seats.
- [x] It ends by running `npx pnpm@12.29.0 install --frozen-lockfile`, `npm test` and `npm run load` in the clone, and removes only its own project.
- [x] Stop the development stack with `docker compose stop`, or the script refuses to start because the ports are busy. Run `bash scripts/verify-clean-clone.sh`. Expected: exit 0 on an image cache without this project's images. Save the output, without local paths. Exit 0 (`evidence/clean-clone.txt`); with the development stack running the script refuses with exit 3. The images were built with `--no-cache`; the base images were already present.
- [x] Commit: `test: verify startup from a fresh clone` Done as three commits: the script, a quieter script, and the evidence.

### K02: Automated checks and final review

**Priority** P0 for the review, P1 for CI · **Depends on** J01, K01 · **Covers** all rules · **Status:** tested

**Files**
- Create: `.github/workflows/ci.yml`, `evidence/review.md`
- Modify: whatever the review proves wrong

**Consumes** the root scripts and all evidence. **Produces** review record and fixes.

- [x] Write the workflow: install from the lockfile, format, lint, typecheck, build, unit tests; then start Compose and run core and integration tests. It cannot run before the owner publishes the repository, so describe it as not yet run. Written; lint runs after the build (a fresh copy failed lint before it); **it has not run on GitHub**. Later: it ran green for commits c1d0dda and 67b1a4d (`evidence/review.md`).
- [x] Run the same commands locally. Expected: exit 0 for each. Run in a clean copy from `git ls-files`: all exit 0.
- [x] Measure branch coverage of `packages/booking-core` with `@vitest/coverage-v8`, pinned to the Vitest version, over the unit and core projects. Save the figure in `evidence/` and compare it with the 90% target. Report a lower figure as it is; do not add tests without useful assertions to raise it. Measured 57.14%: **the 90% target is missed** (`evidence/coverage.txt`).
- [x] Ask a reviewer who did not write the code to attack it in separate passes: locking and SQL, messaging and recovery, API and idempotency, security and containers, web page. Each finding needs a file, a line and a way to reproduce it. Done by five AI passes, each finding checked by a second AI reader; no human reviewer (`evidence/review.md`).
- [x] Turn each confirmed finding into a failing test, then fix it. Record rejected findings with the reason.
- [x] Run `pnpm audit` and check that images run as a non-root user and that the repository contains no real credential. Record the results and anything that could not be checked. One high `effect` finding through the pinned Prisma remains; the gateway's master process is root (`evidence/review.md`). Fixed in K04 (the `effect` finding).
- [x] Run `npm test`, `npm run test:resilience`, `npm run test:e2e` and `npm run load` after the last fix. Expected: exit 0. Update the evidence files if the code changed.
- [x] Commit: `chore: add CI checks and fix review findings`

### K03: Optional monitoring profile

**Priority** P2 · **Depends on** J01, K01 · **Covers** [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) §10 · **Status:** skipped. It was the first task to cut and was cut: no monitoring profile, metrics, dashboard or alerts exist. What would be monitored is written in [DESIGN.md](DESIGN.md). The steps below stay unticked

**Files**
- Create: `infrastructure/monitoring/`
- Modify: `compose.yaml` (profile `observability`), `docs/INFRASTRUCTURE.md` (operating steps)

**Consumes** the running stack. **Produces** nothing other tasks need.

- [ ] Start only when every P0 and P1 task is tested.
- [ ] Write the operating steps first, because they are useful without the tools: database, Redis and broker outages, and stuck work. DLQ steps already exist in [docs/RABBITMQ_DESIGN.md](docs/RABBITMQ_DESIGN.md) §7. Run each command once.
- [ ] If time remains, add metrics and a dashboard behind `docker compose --profile observability up`.
- [ ] Check that a plain `docker compose up` starts no additional service. Run `npm test`. Expected: pass.
- [ ] Commit: `feat: add an optional monitoring profile and operating steps`

---

### K04: Small closing fixes

**Priority** P1 · **Depends on** K01 · **Covers** the points left open by the reviews of H05, K02 and K01 · **Status:** tested

**Files**
- Modify: `scripts/verify-clean-clone.sh`, `tests/load/`, `tests/core/confirm-vs-expiry.test.ts`, `apps/api/src/http/`, `apps/api/src/main.ts`, `pnpm-workspace.yaml`, `apps/web/src/`, `docs/INFRASTRUCTURE.md`, `.env.example`, `evidence/`
- Create: `tests/e2e/closing-fixes.spec.ts`

**Consumes** the finished stack. **Produces** nothing other tasks need. No new features.

- [x] The clean-clone script: stops with a message when `lsof` is missing; marks its project as started before the build; reports a failed `down -v` and any container or volume of its own project left behind; scrubs the failure output; prints `docker compose ps` and the last logs when `up` fails; unsets every variable that `compose.yaml` reads.
- [x] The load script counts a hold answered 201 without `holdId`, a confirm answered 200 without `bookingId` and a seat map that is not a list as problems (`tests/unit/load-report.test.ts`).
- [x] `confirm-vs-expiry.test.ts` restarts the workers in a `finally`, and has no unused parameter.
- [x] The late log line says "request failed after it was answered or the client left".
- [x] `client-error.ts` writes no 400 on a socket whose answer has started, and reports one line with the request id and the parser's error code, never headers.
- [x] `pnpm audit`: an override for `@prisma/config>effect` (3.22.1). Kept: generate, migration, build and all tests pass; no known vulnerabilities.
- [x] The focus fallback does not scroll after a mouse or a touch; a lost confirm clears only its own network message; the buttons of a hold that replaced another one wait for the settle time also in the gap after the click; a Leave that turns out to be an offer follows the one focus rule; two comments corrected or merged (`tests/e2e/closing-fixes.spec.ts`).
- [x] `docs/INFRASTRUCTURE.md` and `.env.example` name `APP_IMAGE` and `WEB_IMAGE` (`tests/unit/compose-startup.test.ts`); `evidence/review.md` records the audit result and who answered the control-character request.
- [x] Full checks on the final code: typecheck, lint, format check, `npm test`, `npm run test:e2e`, `npm run test:resilience`.
- [x] Commit, stop the development stack, run `bash scripts/verify-clean-clone.sh`, save its output as `evidence/clean-clone.txt`, start the stack again and commit the evidence.
- [x] Commit: `fix: close the minor points of the last reviews`

### K05: Fixes from the final review

**Priority** P1 · **Depends on** K04, L01 · **Covers** the findings of the final review of the whole project (`evidence/review.md`) · **Status:** tested

**Files**
- Modify: `apps/web/src/components/board.tsx`, `apps/api/src/main.ts`, `packages/database/src/outbox.ts`, `packages/booking-core/src/idempotency.ts`, `scripts/verify-clean-clone.sh`, `tests/integration/` (`schema`, `t2-confirm-vs-expiry`, `error-contract`, `error-log-once`, `rate-limit-window`), `tests/e2e/final-review.spec.ts`, README, SPEC, REQUIREMENTS, DESIGN, TASKS, `docs/`, `evidence/`

**Consumes** the finished stack and the findings of the final review. **Produces** nothing other tasks need. No new features.

- [x] A confirm that answered 503 and then shows as booked in the next poll clears its own error; an error of another action with the same code stays (`tests/e2e/final-review.spec.ts`, failed on the old page first).
- [x] Two more refused direct writes in the schema test (a second booking of a seat, a second offer for one waitlist entry), each asserting the name of its constraint; each was shown to be accepted when that constraint is dropped inside a rolled-back transaction.
- [x] T2 with a deadline of 400 ms and confirms sent from 200 ms before it to 60 ms after it; run at least 5 times, win counts reported.
- [x] The invariants check runs in `error-contract`, `error-log-once` and `rate-limit-window`; README, SPEC and REQUIREMENTS no longer say "after every test".
- [x] Documents: `CONCURRENCY_AND_CONSISTENCY.md`, `DATABASE_DESIGN.md`, ADR 0006 and 0008, `PROJECT_STRUCTURE.md`, `TESTING_STRATEGY.md`, README (ports, load claim, the R7 skip, the confirm example), SPEC section 11 and the idempotency line, REQUIREMENTS counts, DESIGN (stays under its earlier length), K02 lines of this file, `evidence/review.md` (a section on the final review and the password line).
- [x] Code comments of `outbox.ts` and `idempotency.ts` corrected; the client-error log text is neutral; `diagnose()` in the clean-clone script cannot end the script.
- [x] Full checks on the final code: typecheck, lint, format check, `npm test`, `npm run test:e2e`, the resilience files touched.
- [x] Commit: `fix: close the findings of the final review`
- [x] Stop the stack, run `bash scripts/verify-clean-clone.sh`, save its output as `evidence/clean-clone.txt`, start the stack again, update the counts quoted from it.
- [x] Commit: `test: record the fresh clone run on the final code`

---

# Phase L: documents and submission

### L01: README, DESIGN, requirements matrix and AI log

**Priority** P0 · **Depends on** K02 · **Covers** SPEC §1 (documents) · **Status:** tested

**Files**
- Create: `README.md`, `DESIGN.md`
- Modify: `REQUIREMENTS.md`, `docs/AI_MISTAKES.md`, `TASKS.md` (statuses), any document the code has made wrong

**Consumes** SPEC, evidence, `docs/AI_MISTAKES.md`. **Produces** the documents L02 and L03 refer to.

- [x] Write README.md: what it is; one-command start; tests; load script; safe clean-up and what `docker compose down -v` deletes; endpoints with two examples; assumptions and limits (SPEC §11); why polling was chosen; what was skipped and why; what would come next. Link to SPEC.md and evidence instead of repeating them.
- [x] Add a section titled exactly `Where the AI was wrong`, built from `docs/AI_MISTAKES.md`: the mistake, how it was found, the fix, and the test or commit that shows it.
- [x] Write DESIGN.md with four topics: how double booking is prevented and why this way; what breaks first with 50,000 seats and 200,000 people, marked as reasoning and not measurement; what to monitor and alert on; one rejected approach. At most two printed pages (about 900 words). Check the printed length.
- [x] Fill REQUIREMENTS.md with the real files, tests, evidence and status of each rule. Use `verified` only as the legend defines it.
- [x] Follow the README from a fresh clone, copying each command. Expected: every command does what the README says.
- [x] Commit: `docs: add README, design summary and updated requirements matrix`

### L02: Evidence and AI session export

**Priority** P0 · **Depends on** L01 · **Covers** AI transparency · **Status:** tested

**Files**
- Create: `docs/ai-session/` (the export and an index), `evidence/README.md`

**Consumes** evidence and the session records. **Produces** the index and export.

- [x] Write `evidence/README.md`: for each file, what it shows, how it was produced, on which commit and date, and what it does not show.
- [x] Find the export command in the installed AI tool's own help. Do not guess one. Export every session of this project, including planning and subagent sessions where the tool keeps them. State what is missing.
- [x] Check the export for credentials, private files, personal data and local paths. Replace each with `[removed: <kind>]` and list the kinds of removal. Change nothing else, especially not mistakes.
- [x] Write down the actual working time from records (commit and session times). If a period is unknown, say so; do not estimate it silently.
- [x] Search the whole repository, history included, for credentials and private data. Report any finding in history to the owner; do not rewrite history.
- [x] Commit: `docs: add evidence index and AI session export`

### L03: Submission package, then owner only

**Priority** P0 · **Depends on** L02 · **Covers** submission · **Status:** planned

**Files**
- Create: nothing in the repository. Hand the drafts to the owner directly.

**Consumes** L01, L02. **Produces** drafts for the owner. No commit: nothing in the repository changes.

- [ ] Draft the owner's checklist, with one evidence path per item; leave an item open if it has no evidence: seed; holds with keys; no double booking; safe confirm; expiry workers; waitlist exactly once; shared rate limit; migrations and constraints; live map with countdown; timezone and Arabic; two APIs and two workers from one command; integration tests; load script; DESIGN.md; AI session and "Where the AI was wrong".
- [ ] Draft the step-by-step explanation of "confirm meets expiry while a worker serves the waitlist", with real file and function names: who takes the event lock, when the clock is read, what the loser sees, what the handoff does, when the message is acknowledged, and what a repeated delivery finds.
- [ ] Copy the load output from the evidence file unchanged.
- [ ] Prepare a walkthrough of the code and one practised live change: change the hold length and list everything that must change with it (migration constraint, SPEC, texts, tests). Do this on a separate branch and delete nothing from the submission.
- [ ] Report to the owner: status of each gate, known problems, skipped work, the working tree state.
- [ ] **Stop. Owner only:** decide the owner-only form fields, create the public repository, push, check that the CI run is green, submit the form.
