# Infrastructure

`compose.yaml` and `infrastructure/docker/app.Dockerfile` exist (task C01); this document is the design they follow. Images, ports and the host prerequisites are fixed in [SPEC section 9](../SPEC.md#9-setup-and-topology) and are not repeated. Everything marked *proposed* is chosen here and is open to change. Items under "To verify" must be checked when the files are written.

## 1. Services, start order and health checks

| Service | Waits for | Health check (proposed) |
|---|---|---|
| `postgres` | nothing | `pg_isready -h 127.0.0.1 -U booking -d booking` |
| `redis` | nothing | `redis-cli ping` |
| `rabbitmq` | nothing | `rabbitmq-diagnostics -q ping` |
| `migrate` | `postgres` healthy | none; success is exit code 0. Stops if the encoding is not UTF-8 ([SPEC section 9](../SPEC.md#9-setup-and-topology)) |
| `api-1`, `api-2` | `migrate` completed, `redis` healthy, `rabbitmq` healthy | HTTP 200 from `GET /health` on the container's internal port |
| `worker-1`, `worker-2` | same as the API | heartbeat file, below |
| `gateway` | both APIs healthy | HTTP 200 from a gateway-only path such as `/gateway-health` |
| `web` | `gateway` healthy | HTTP 200 from `/` |

- The API does not need RabbitMQ to answer requests (it never connects to it). It waits for `rabbitmq` only so the one-command start brings up a complete system.
- `worker-1` and `worker-2` are two separate services, not `replicas`: the tests kill them by name (`tests/support/workers.ts`).
- **A passing health check is liveness, not readiness.** `/health` always returns 200 while the process runs, and reports `degraded` in the body when a dependency is down ([SPEC section 6](../SPEC.md#6-http-api)). `tests/support/global-setup.ts` therefore checks `status: ok` itself, through the gateway, and stops the run with a clear message if it is not.
- Workers have no HTTP port. Liveness (proposed): each loop touches a file in `/tmp` every 10 s and the check fails if the file is older than 30 s. This also catches a blocked event loop.
- Compose start order is not enough; every process also retries its connections at start (brief, section 9). Pool and loop sizes: [SPEC section 9](../SPEC.md#9-setup-and-topology).
- Healthy start is also what `docker compose up -d --wait` waits for, which is what the test setup tells the user to run.

**To verify:** how the installed Compose version treats the one-shot `migrate` under `up -d --wait`. If it reports an error for a service that exits with code 0, start with `up -d` and poll `/health` instead, and change the message in `global-setup.ts`.

**Result (C01):** `docker compose up -d --build --wait` exits 0 with `migrate` exited with code 0 (`service_completed_successfully`); no change was needed.

## 2. Networks and ports

- `edge` network: `gateway`, `web`, `api-1`, `api-2`.
- `data` network: `postgres`, `redis`, `rabbitmq`, `migrate`, both APIs, both workers.
- Host ports are in [SPEC section 9](../SPEC.md#9-setup-and-topology). Port 15673 on the host is the AMQP port 5672 inside the container, and the test URL is `amqp://booking:booking@127.0.0.1:15673` (`tests/support/env.ts`). No management port is published, and the image is not the `-management` variant, so operations use `rabbitmqctl` (see [RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md)).
- The brief asks for an internal network for the data stores. Docker cannot publish ports from an `internal` network, and the host tests need them, so `data` is not internal; the ports are bound to 127.0.0.1 only instead.
- The APIs listen on an internal port (proposed 4000) with no host port; the only way in is Nginx.

## 3. Environment variables

Every variable has a default, so no `.env` is needed ([SPEC section 9](../SPEC.md#9-setup-and-topology)). `.env.example` lists them. The defaults are for local use only and are not secrets; production must inject its own. Names are proposed.

| Variable | Default | Used by |
|---|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `booking`, `booking`, `booking` | postgres, apps |
| `DATABASE_URL` | built from the three above, host `postgres`; a value in the environment replaces it (needed for a password with reserved characters, which must be percent-encoded) | apps |
| `REDIS_URL` | `redis://redis:6379` | API |
| `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS` | `booking`, `booking` | rabbitmq |
| `AMQP_URL` | built from the two above, host `rabbitmq`, heartbeat 15 s (proposed); a value in the environment replaces it | worker |
| `INSTANCE_ID` | `api-1`, `api-2`, `worker-1`, `worker-2` | API (header `X-Instance-Id`), worker logs |
| `DB_POOL_MAX` | 10 for API, 8 for workers | apps |
| `PORT` | 4000 | API only; the port inside the container |
| `POSTGRES_HOST_PORT`, `REDIS_HOST_PORT`, `RABBITMQ_HOST_PORT` | 15432, 16379, 15673 | compose, to move the host ports |
| `API_REWRITE_TARGET` | `http://gateway:8080` | web, **build argument only** ([SPEC section 8](../SPEC.md#8-web-page)) |
| `LOG_LEVEL` | `info` | apps |
| `APP_IMAGE`, `WEB_IMAGE` | `event-seat-booking-app:local`, `event-seat-booking-web:local` | compose, the names of the two built images. Only `scripts/verify-clean-clone.sh` changes them, so that its fresh clone never replaces or removes the images of the development stack |

The three database timeouts follow SPEC and are set on the connection by the application, not by environment. `DB_POOL_MAX` defaults to the SPEC pool sizes. User and password variables for PostgreSQL and RabbitMQ are read only when their volume is first created. Changing them later does nothing until the volume is deleted.

## 4. Volumes and what stops, restarts and deletes

| Volume | Mount | Holds |
|---|---|---|
| `postgres-data` | `/var/lib/postgresql` (PostgreSQL 18, not `.../data`) | All business data |
| `rabbitmq-data` | `/var/lib/rabbitmq` | Queues and unacknowledged messages |
| none for Redis | | The limiter window; it has no persistence (proposed: windows last 60 s, so a Redis restart only relaxes the limit briefly) |

Pin `hostname: rabbitmq` on the broker. RabbitMQ names its data directory after the node name, which defaults to the container hostname, and a recreated container gets a new one; without a fixed hostname the old data is left behind unseen. **To verify** on the pinned image.

| Command | Effect |
|---|---|
| `docker compose stop` or `restart` | Keeps everything. Seats, bookings, holds and queues survive |
| `docker compose down` | Removes containers and networks; **volumes stay**. The next `up` keeps all data; the seed does not reset anything |
| `docker compose down -v` | Also deletes both volumes. Database returns to 500 free seats at the next start, all bookings and holds are gone, queues are empty |
| Deleting only `rabbitmq-data` | No business data lost; work is recovered from the outbox ([FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md)) |
| Deleting only `postgres-data` | All bookings gone. Old messages may remain in the queues; the consumer acknowledges them without effect ([RABBITMQ_DESIGN.md](RABBITMQ_DESIGN.md) section 8) |

## 5. Restart policy

`restart: unless-stopped` for all long-running services except the workers, which use `restart: "no"`. T3 kills the workers and must be the only one to start them again; a restart policy could undo the frozen moment the test depends on. The cost: a crashed worker stays down until `docker compose up -d`. The second worker carries on meanwhile.

## 6. Nginx rules

All values proposed unless SPEC states them.

- Upstream `api` with `api-1` and `api-2`, round robin, `max_fails=1 fail_timeout=5s` for passive failure detection. Add `zone` (shared memory) and `worker_processes 1`, so alternation is strict across requests: T4 and the instance checks in T1 assume both instances are used.
- `proxy_next_upstream` is **off for everything except plain reads**: `GET /events/:id`, `GET /events/:id/seats`, `GET /me`, `GET /health`, in one location with `proxy_next_upstream error timeout` and at most 2 tries. Nginx on its own retries `GET` and `DELETE` but not `POST`; a retried `DELETE /holds` would answer 409 after the first attempt succeeded, so `DELETE` is not retried either. `POST` is never retried ([SPEC section 9](../SPEC.md#9-setup-and-topology)).
- Timeouts: connect 2 s, send and read 20 s. One request can wait longer than a single statement timeout: up to 10 s for a connection to look up a stored answer, 10 s for the transaction's connection, and 10 s each for the key lock and the event lock, so the sum can pass 40 s although every wait is within its own limit. The API therefore answers 503 by itself at 15 s (`REQUEST_BUDGET_MS`), before the gateway's 20 s; a timeout at the gateway counts as a failure of the instance (`max_fails=1`). Nginx's timeout is then reached only by an instance that is really stuck, and a request already started may still commit after the 503 ([SPEC 4.1](../SPEC.md#41-one-lock-then-the-clock)). `tests/resilience/request-deadline.test.ts` shows it.
- Failure answers: `error_page 502 503 504` returns JSON `{"error": {"code": "SERVICE_UNAVAILABLE", ...}}` with status 503; a body above the application's 16 KB limit must reach the application, so `client_max_body_size` is above it (proposed 64k) and Nginx's own 413 uses the same JSON shape ([SPEC section 6](../SPEC.md#6-http-api)). Nginx answers 505 (an HTTP version above 1 on this plain port) and its own 500 in the same JSON shape, and the API answers a request that Node's parser refuses (oversized headers, control characters) with the same 400 JSON. Nginx adds `Cache-Control: no-store` to its own answers; they have no `X-Instance-Id`, because no instance answered.
- Headers: add `X-Request-Id` (`$request_id`); pass `X-User-Id`, `Idempotency-Key` and `Retry-After` unchanged; the application sets `X-Instance-Id` and `Cache-Control`.
- The gateway does not rewrite or inspect bodies, and does no rate limiting; the limiter is in the API.
- Upstream names are resolved when Nginx starts, so the gateway starts only after both APIs are healthy. If an API container is recreated it can get a new address. The gateway depends on both APIs with `restart: true`, so a plain `docker compose up -d` restarts it too. Recreating an API *by name* does not: then run `docker compose restart gateway`. The brief asks that failover behaviour be tested, not promised.

## 7. Image build

- One multi-stage Dockerfile in `infrastructure/docker/` (proposed): a dependency stage using `pnpm install --frozen-lockfile`, a build stage, a small runtime stage for API, worker and migrate (same image, different command), and a separate stage for the web page that takes `API_REWRITE_TARGET` as a build argument.
- Base `node:24.24.0-alpine3.24`, non-root user, `.dockerignore` excluding `node_modules`, `.git`, `.env`, `tests` and `evidence`.
- Run Node under `init: true` so signals reach it.

## 8. Graceful shutdown

Compose sends SIGTERM, then SIGKILL after `stop_grace_period` (proposed 30 s for workers, 15 s for API and gateway).

- **API:** stop accepting connections, let in-flight requests finish, close the pool.
- **Worker:** cancel consumers first so no new delivery starts, stop the relay and reconciler loops, wait for in-flight transactions (bounded by the 15 s statement timeout, so a 20 s drain limit is proposed), close channel and connection. Anything unfinished is redelivered; the transaction rolls back.
- A forced SIGKILL is the T3 crash and is safe by design ([FAILURE_SCENARIOS.md](FAILURE_SCENARIOS.md)).

## 9. Logging

JSON lines on standard output: `nestjs-pino` in the API, Pino in the workers. Every line has the instance id. The API writes one line per request, with the gateway's `X-Request-Id` as `req.id` (a failed request is that same line, with the error class and code; it is not logged a second time). That id becomes the `correlationId` of the outbox row and the message envelope, and the worker's lines about one piece of work carry `messageId`, `type` and `correlationId`, so one request can be followed into the background. Worker lines that are not about one piece of work (start, stop, loops) have no correlation id. Never logged: user names, idempotency keys, request bodies, message payloads, connection strings.

## 10. Optional observability (not implemented)

A Compose profile `observability` (proposed) could add Prometheus and Grafana. The default start must not depend on it. Nothing in this repository provides metrics, dashboards or alerts yet, and none must be claimed until they exist and have been run. Candidate alerts are in the brief, section 11.2.
