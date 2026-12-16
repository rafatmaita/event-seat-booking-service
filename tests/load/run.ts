// Load run: 1,000 users, each fetches the seat map, holds 1-4 random free seats and confirms if it got them.
// Run with `npm run load` (Node 24 runs this file directly). Exit code 1 means a check failed.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { env } from '../support/env.ts';
import { failures, formatReport, percentile, type LoadRun, type RequestSample } from './report.ts';
import { verify } from './verify.ts';

const SEEDED_EVENT = 'summer-concert-2027';

const { values: args } = parseArgs({
  options: {
    users: { type: 'string', default: '1000' },
    window: { type: 'string', default: '10' },
    seed: { type: 'string' },
    event: { type: 'string' },
    'allow-seeded': { type: 'boolean', default: false },
  },
});
function usage(message: string): never {
  console.error(message);
  process.exit(2);
}
const users = Number(args.users);
const windowSeconds = Number(args.window);
if (!Number.isInteger(users) || users < 1) usage('--users must be a positive integer');
if (!(windowSeconds > 0 && windowSeconds <= 60)) usage('--window must be more than 0 and at most 60 seconds');
if (args.event === SEEDED_EVENT && !args['allow-seeded']) {
  usage(`${SEEDED_EVENT} is the seeded event; pass --allow-seeded to use it anyway`);
}
const seed = args.seed === undefined ? Math.floor(Math.random() * 2 ** 32) : Number(args.seed);

/** Small seeded generator (mulberry32), so --seed repeats the delays and the seat choices. */
function random(state: number): () => number {
  let a = state >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const db = new pg.Pool({ connectionString: env.databaseUrl, max: 3 });
db.on('error', () => {});

async function createEvent(): Promise<string> {
  const id = `load-${randomUUID()}`;
  await db.query(
    `INSERT INTO events (id, name, starts_at, timezone)
     VALUES ($1, 'Load Test Event', timestamp '2027-06-20 20:00' AT TIME ZONE 'Asia/Amman', 'Asia/Amman')`,
    [id],
  );
  await db.query(
    `INSERT INTO seats (event_id, seat_id, section, row_no, seat_no)
     SELECT $1, s || '-' || r || '-' || n, s, r, n
       FROM unnest(ARRAY['A','B','C','D','E']) s, generate_series(1, 10) r, generate_series(1, 10) n`,
    [id],
  );
  return id;
}

const samples: RequestSample[] = [];
const confirmedBookingIds: string[] = [];
let usersWithoutFreeSeat = 0;
const startedAt: number[] = [];

async function call(operation: RequestSample['operation'], method: string, path: string, user: string, body?: unknown) {
  const begin = performance.now();
  try {
    const response = await fetch(env.gatewayUrl + path, {
      method,
      headers: { 'X-User-Id': user, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as any) : undefined;
    samples.push({
      operation,
      status: response.status,
      code: response.status >= 400 ? (parsed?.error?.code ?? null) : null,
      ms: performance.now() - begin,
    });
    return { status: response.status, body: parsed };
  } catch {
    samples.push({ operation, status: null, code: null, ms: performance.now() - begin });
    return { status: null, body: undefined };
  }
}

async function simulateUser(index: number, eventId: string, runId: string, delayMs: number) {
  const next = random(seed * 1_000_003 + index);
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  startedAt.push(performance.now());
  const user = `load-${runId}-${index}`;
  const map = await call('seats', 'GET', `/events/${eventId}/seats`, user);
  if (map.status !== 200) return;
  const free: string[] = map.body.filter((s: any) => s.status === 'free').map((s: any) => s.seatId);
  if (free.length === 0) {
    usersWithoutFreeSeat++;
    return;
  }
  const wanted = Math.min(1 + Math.floor(next() * 4), free.length);
  const seatIds: string[] = [];
  while (seatIds.length < wanted) {
    const [picked] = free.splice(Math.floor(next() * free.length), 1);
    seatIds.push(picked as string);
  }
  const held = await call('hold', 'POST', `/events/${eventId}/holds`, user, { seatIds });
  if (held.status !== 201) return;
  const confirmed = await call('confirm', 'POST', `/holds/${held.body.holdId}/confirm`, user);
  if (confirmed.status === 200) confirmedBookingIds.push(confirmed.body.bookingId);
}

const eventId = args.event ?? (await createEvent());
const runId = randomUUID().slice(0, 8);
console.log(`Seed: ${seed}`);
console.log(`Event: ${eventId}`);
console.log(`Gateway: ${env.gatewayUrl}`);

const delayRandom = random(seed);
const begin = performance.now();
await Promise.all(
  Array.from({ length: users }, (_, index) =>
    simulateUser(index, eventId, runId, delayRandom() * windowSeconds * 1000),
  ),
);
const totalMs = performance.now() - begin;

const check = await verify(db, eventId, confirmedBookingIds);
await db.end();
const run: LoadRun = {
  users,
  startWindowMs: startedAt.length > 0 ? Math.max(...startedAt) - Math.min(...startedAt) : 0,
  samples,
  totalMs,
};
console.error(`Users who found no free seat and sent no hold: ${usersWithoutFreeSeat}`);
for (const operation of ['seats', 'hold', 'confirm'] as const) {
  const ms = samples.filter((s) => s.operation === operation).map((s) => s.ms);
  const [p50, p95, max] = [percentile(ms, 50), percentile(ms, 95), Math.max(0, ...ms)].map(Math.round);
  console.error(`Latency ${operation}: n=${ms.length} p50=${p50} ms p95=${p95} ms max=${max} ms`);
}
console.log(formatReport(run, check));
const problems = failures(run, check);
for (const problem of problems) console.error(`FAILED: ${problem}`);
process.exit(problems.length > 0 ? 1 : 0);
