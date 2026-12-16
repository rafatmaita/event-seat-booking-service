# README walkthrough from a fresh clone (L01)
# What this is: the commands of README.md, followed in a clone of the repository at commit 3d700f2 (the code of the final
# review task; L01 changed documents only), in its own Compose project, with its own image names, after the development
# stack was stopped with `docker compose stop` (ports 8080 and 3000 are fixed in compose.yaml). The development stack was
# started again afterwards, and its row counts (events, seats, booked seats, bookings, holds, outbox rows) were the same
# before and after: 9, 4500, 3500, 1422, 1422, 1422. The clone's containers, volumes, network and two images were removed.
# Not in this file: the resilience tests, the browser tests and `npm run coverage`, which the README also lists. They were
# run on the development stack (see the commit), not in the clone.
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
