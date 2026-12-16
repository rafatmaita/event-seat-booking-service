# README walkthrough from a fresh clone (L01)
# Date: 2026-12-16 (local time UTC+03:00; the first part ran at about 10:55 local, the second part is dated at its heading).
# Machine: Apple M5 (arm64), macOS 27.2.1, Docker 29.8.2 (Docker Desktop), Node v24.21.0, pnpm 12.29.0 via npx.
# What this is: the commands of README.md, followed in a clone of the repository at commit 3d700f2 (the code of the final
# review task; L01 changed documents only), in its own Compose project, with its own image names, after the development
# stack was stopped with `docker compose stop` (ports 8080 and 3000 are fixed in compose.yaml). The development stack was
# started again afterwards, and its row counts (events, seats, booked seats, bookings, holds, outbox rows) were the same
# before and after: 9, 4500, 3500, 1422, 1422, 1422. The clone's containers, volumes, network and two images were removed.
# Not followed in a clone: the resilience tests, the browser tests and `npm run coverage`, which the README also lists. They were
# run on the development stack (see the commit), not in the clone. See also the last section of this file.
# Times: Vitest's "Start at" line is the host's local time (UTC+03:00). Local paths were replaced by <project root>.
# Only the last lines of the install, test and load output were kept (the first lines are progress noise). Nothing was
# edited except the path.

$ docker compose up -d --build --wait      -> exit 0, nine services healthy (about 30 s here: base layers were cached)
$ curl -s localhost:8080/health
{"status":"ok","database":"up","redis":"up"}
$ curl -s -H 'X-User-Id: sam' localhost:8080/events/summer-concert-2027
{"id":"summer-concert-2027","name":"Summer Concert","startsAt":"2027-06-20T17:00:00.000Z","timezone":"Asia/Amman","sections":["A","B","C","D","E"]}
$ seat map: 500 seats, 500 free; web page 200; /docs 200
$ curl -s -X POST localhost:8080/events/summer-concert-2027/holds -H 'X-User-Id: sam' -H 'Content-Type: application/json' -H 'Idempotency-Key: demo-1' -d '{"seatIds":["A-1-1","A-1-2"]}'
{"holdId":"9a61235f-85c2-497f-bcab-69524805b809","seatIds":["A-1-1","A-1-2"],"status":"active","expiresAt":"2026-12-16T08:05:29.061Z"}
$ curl -s -X POST localhost:8080/holds/<holdId>/confirm -H 'X-User-Id: sam' -H 'Idempotency-Key: demo-2'
{"bookingId":"e7684768-73c0-4687-b768-4225eed4ffd6","seatIds":["A-1-1","A-1-2"]}
$ the same hold request again with Idempotency-Key demo-1 -> the same 201 body, nothing new created

$ npx pnpm@12.29.0 install --frozen-lockfile
✓ 1 dependency was built: prisma@7.10.1
✓ 1 dependency build came from the side-effects cache: @prisma/engines@7.10.1
· Lockfile is up to date, resolution step is skipped

Done in 1.1s using pnpm v12.29.0
install exit=0
$ npm test
Loaded Prisma config from prisma.config.ts.

Prisma schema loaded from prisma/schema.prisma.

✔ Generated Prisma Client (7.10.1) to ./src/generated in 21ms


 RUN  v5.1.2 <project root>


 Test Files  55 passed (55)
      Tests  388 passed (388)
   Start at  10:55:42
   Duration  85.73s (tests 97%, transform 1%, import 1%)

test exit=0
$ npm run load
Gateway: http://localhost:8080
Users who found no free seat and sent no hold: 783
Latency seats: n=1000 p50=3 ms p95=7 ms max=20 ms
Latency hold: n=217 p50=3 ms p95=8 ms max=14 ms
Latency confirm: n=210 p50=3 ms p95=8 ms max=18 ms
Simulated users: 1000
User start window: 10.0 s
Total HTTP requests: 1427
Successful holds: 210
Successful confirmations: 210
Seats booked: 500
Double bookings found: 0
Failed requests by error code: SEAT_UNAVAILABLE=7
HTTP status distribution: 200=1210, 201=210, 409=7
p95 response time: 7 ms
Total run time: 10.0 s
load exit=0
DONE

$ docker compose stop
 Container l01-readme-check-redis-1 Stopped 
 Container l01-readme-check-rabbitmq-1 Stopped 
exit=0
$ docker compose up -d --wait
 Container l01-readme-check-gateway-1 Healthy 
 Container l01-readme-check-web-1 Healthy 
exit=0
bookings of sam: 1
$ docker compose down   (volumes stay)
 Network l01-readme-check_edge Removing 
 Network l01-readme-check_data Removed 
 Network l01-readme-check_edge Removed 
l01-readme-check_postgres-data
l01-readme-check_rabbitmq-data
$ docker compose up -d --wait   (after down)
 Container l01-readme-check-gateway-1 Healthy 
 Container l01-readme-check-web-1 Healthy 
exit=0
bookings of sam: 1
$ docker compose down -v
 Volume l01-readme-check_postgres-data Removed 
 Volume l01-readme-check_rabbitmq-data Removed 
 Network l01-readme-check_edge Removed 
 Network l01-readme-check_data Removed 
left containers:
left volumes:
(none above = clean)
DONE

## Second part: the static and unit commands, in a fresh clone (added after review)
# Date: 2026-12-16, 11:22 local time (UTC+03:00). Same machine and versions as above. Clone of commit 9c0ee75 made with
# `git clone` into a scratch folder, then `npx pnpm@12.29.0 install --frozen-lockfile`. No Docker was needed for any of
# these. Only the last lines of each output are kept; the clone's folder is shown as <clone>.
# The first `npm run test:unit` was run BEFORE `npm run build`, as the README used to allow: 4 files fail with
# "Failed to resolve entry for package @booking/worker" (and @booking/messaging). The README now says to build first.

$ npm run test:unit
       | ^
      2| import { startHeartbeat, startLoop } from '@booking/worker';
      3| import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  4 failed | 17 passed (21)
      Tests  155 passed (155)
   Start at  11:22:21
   Duration  722ms (tests 46%, transform 34%, import 14%, worker 5%)

exit=1

$ npm run build
Prisma schema loaded from prisma/schema.prisma.

✔ Generated Prisma Client (7.10.1) to ./src/generated in 19ms

exit=0

$ npm run test:unit


 RUN  v5.1.2 <clone>


 Test Files  21 passed (21)
      Tests  181 passed (181)
   Start at  11:22:24
   Duration  1.34s (tests 66%, transform 20%, import 14%, worker 1%)

exit=0

$ npm run typecheck
Prisma schema loaded from prisma/schema.prisma.

✔ Generated Prisma Client (7.10.1) to ./src/generated in 24ms

exit=0

$ npm run lint

> event-seat-booking-service@0.0.0 lint
> eslint .

exit=0

$ npm run format:check

> event-seat-booking-service@0.0.0 format:check
> prettier --check .

Checking formatting...
All matched files use Prettier code style!
exit=0

# Still not followed in a clone: `npm run test:core`, `test:integration` alone, `test:resilience`, `test:e2e` and
# `npm run coverage` (see the first part of this file for what was followed). `npm run typecheck` and `npm run lint`
# were run after the build above; lint was not run on a clone that had not been built.
