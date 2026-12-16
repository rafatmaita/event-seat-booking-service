// Load run: 1,000 users, each fetches the seat map, holds 1-4 random free seats and confirms if it got them.
// Run with `npm run load` (Node 24 runs this file directly). Exit code 1 means a check failed.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { env } from '../support/env.ts';
import {
  failures,
  formatReport,
  hasString,
  isSeatList,
  percentile,
  type LoadRun,
  type RequestSample,
} from './report.ts';
import { verify } from './verify.ts';

const SEEDED_EVENT = 'summer-concert-2027';

function usage(message: string): never {
  console.error(message);
  process.exit(2);
}
function parseOptions() {
  try {
    return parseArgs({
      options: {
        users: { type: 'string', default: '1000' },
        window: { type: 'string', default: '10' },
        seed: { type: 'string' },
        event: { type: 'string' },
        'allow-seeded': { type: 'boolean', default: false },
      },
    }).values;
  } catch (error) {
    // An unknown flag, a flag without its value or a stray word: a usage error, not a crash with a stack trace.
    return usage(error instanceof Error ? error.message : 'invalid arguments');
  }
}
const args = parseOptions();
const users = Number(args.users);
const windowSeconds = Number(args.window);
if (!Number.isInteger(users) || users < 1) usage('--users must be a positive integer');
if (!(windowSeconds > 0 && windowSeconds <= 60)) usage('--window must be more than 0 and at most 60 seconds');
if (args.event === SEEDED_EVENT && !args['allow-seeded']) {
  usage(`${SEEDED_EVENT} is the seeded event; pass --allow-seeded to use it anyway`);
}
const seed = args.seed === undefined ? Math.floor(Math.random() * 2 ** 32) : Number(args.seed);
if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) usage('--seed must be an integer from 0 to 4294967295');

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

const SEATS_PER_NEW_EVENT = 500; // 5 sections x 10 rows x 10 seats, as inserted below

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

interface Seat {
  seatId: string;
  status: string;
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
function errorCodeOf(body: unknown): string | null {
  const error = isRecord(body) ? body.error : undefined;
  return isRecord(error) && typeof error.code === 'string' ? error.code : null;
}
const seatsOf = (body: unknown): Seat[] =>
  Array.isArray(body)
    ? body.filter((s): s is Seat => isRecord(s) && typeof s.seatId === 'string' && typeof s.status === 'string')
    : [];
const stringField = (body: unknown, name: string): string | null => {
  const value = isRecord(body) ? body[name] : undefined;
  return typeof value === 'string' ? value : null;
};

const samples: RequestSample[] = [];
const confirmedBookingIds: string[] = [];
let usersWithoutFreeSeat = 0;
const startedAt: number[] = [];

/** `answer` says which status is the success of the call and what its body must look like. */
interface Answer {
  status: number;
  valid: (body: unknown) => boolean;
}

async function call(
  operation: RequestSample['operation'],
  method: string,
  path: string,
  user: string,
  body: unknown,
  answer: Answer,
) {
  const begin = performance.now();
  try {
    const response = await fetch(env.gatewayUrl + path, {
      method,
      headers: { 'X-User-Id': user, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    // An answer that is not JSON (an HTML error page, say) keeps its status: it is a wrong answer, not a lost one.
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    samples.push({
      operation,
      status: response.status,
      code: response.status >= 400 ? errorCodeOf(parsed) : null,
      ms: performance.now() - begin,
      ...(response.status === answer.status && !answer.valid(parsed) ? { malformed: true } : {}),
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
  const map = await call('seats', 'GET', `/events/${eventId}/seats`, user, undefined, {
    status: 200,
    valid: isSeatList,
  });
  if (map.status !== 200) return;
  const free = seatsOf(map.body)
    .filter((s) => s.status === 'free')
    .map((s) => s.seatId);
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
  const held = await call(
    'hold',
    'POST',
    `/events/${eventId}/holds`,
    user,
    { seatIds },
    { status: 201, valid: (b) => hasString(b, 'holdId') },
  );
  const holdId = held.status === 201 ? stringField(held.body, 'holdId') : null;
  if (holdId === null) return;
  const confirmed = await call('confirm', 'POST', `/holds/${holdId}/confirm`, user, undefined, {
    status: 200,
    valid: (b) => hasString(b, 'bookingId'),
  });
  const bookingId = confirmed.status === 200 ? stringField(confirmed.body, 'bookingId') : null;
  if (bookingId !== null) confirmedBookingIds.push(bookingId);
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

// One snapshot for all the counts, so that nothing that is still finishing can make them disagree with each other.
const checker = await db.connect();
await checker.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
const check = await verify(
  checker,
  eventId,
  confirmedBookingIds,
  args.event === undefined ? SEATS_PER_NEW_EVENT : undefined,
);
await checker.query('COMMIT');
checker.release();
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
const problems = failures(run, check, { newEvent: args.event === undefined });
for (const problem of problems) console.error(`FAILED: ${problem}`);
process.exit(problems.length > 0 ? 1 : 0);
