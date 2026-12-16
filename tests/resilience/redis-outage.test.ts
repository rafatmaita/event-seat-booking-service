import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cancel, confirm, hold, me, mustHold, newUser, request, seatMap } from '../support/api.js';
import { queueLength } from '../support/broker.js';
import { apiLinesOf } from '../support/logs.js';
import { createTestEvent, dropTestEvent, expectNoViolations, sleep, waitFor } from '../support/db.js';
import { pauseServices, restoreServices, startService, stopService, waitForStack } from '../support/services.js';

const run = promisify(execFile);

let eventId: string;
let deadLettersBefore: number;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  try {
    await restoreServices(['redis']);
    await waitForStack();
  } finally {
    await dropTestEvent(eventId);
  }
});
afterAll(async () => expect(await queueLength('booking.dlq')).toBe(deadLettersBefore));

/** What a client sees while Redis cannot answer: new holds are refused, everything else carries on (SPEC 7.2). */
async function expectCarriesOnWithoutRedis(setup: {
  keyed: { user: string; key: string; first: string };
  toConfirm: { user: string; holdId: string };
  toCancel: { user: string; holdId: string };
}): Promise<number> {
  const started = Date.now();
  const refused = await hold(eventId, newUser('new'), ['B-1-1']);
  const refusedAfterMs = Date.now() - started;
  expect(refused.status).toBe(503);
  expect(refused.body.error.code).toBe('SERVICE_UNAVAILABLE');
  expect(refused.headers.get('content-type')).toMatch(/json/);
  // A 5xx is logged once, with its cause (SPEC 7.2: the Redis failure is the reason for this 503).
  const lines = await apiLinesOf(refused.headers.get('x-request-id')!);
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0]!)).toMatchObject({ res: { statusCode: 503 }, err: { type: 'RateLimiterUnavailable' } });

  // A replay is answered from the stored record before the limiter is asked, so it is the identical 201.
  const { user, key, first } = setup.keyed;
  const replay = await hold(eventId, user, ['A-1-1'], key);
  expect(replay.status).toBe(201);
  expect(replay.text).toBe(first);

  expect((await seatMap(eventId, newUser('reader'))).status).toBe(200);
  expect((await me(user)).status).toBe(200);
  expect((await confirm(setup.toConfirm.holdId, setup.toConfirm.user)).status).toBe(200);
  expect((await cancel(setup.toCancel.holdId, setup.toCancel.user)).status).toBe(204);

  // Two requests, so that both API instances are met: each says degraded and names Redis.
  for (let i = 0; i < 2; i++) {
    const health = await request('GET', '/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'degraded', database: 'up', redis: 'down' });
  }
  return refusedAfterMs;
}

async function prepare() {
  const keyedUser = newUser('keyed');
  const key = `key-${keyedUser}`;
  const first = await hold(eventId, keyedUser, ['A-1-1'], key);
  expect(first.status).toBe(201);
  const [confirmer, canceller] = [newUser('confirmer'), newUser('canceller')];
  return {
    keyed: { user: keyedUser, key, first: first.text },
    toConfirm: { user: confirmer, holdId: await mustHold(eventId, confirmer, ['C-1-1']) },
    toCancel: { user: canceller, holdId: await mustHold(eventId, canceller, ['D-1-1']) },
  };
}

/** After Redis is back, holds work again within 10 s. A fresh user each time: no earlier attempt can have used a slot. */
async function expectHoldsWorkAgain(): Promise<number> {
  const started = Date.now();
  await waitFor(
    'new holds to work again',
    async () => (await hold(eventId, newUser('after'), ['E-1-1'])).status === 201,
    10_000,
  );
  return Date.now() - started;
}

describe('R8 and SPEC 7.2: Redis is away', () => {
  it('a stopped Redis: new holds are 503, replays, reads, confirm and cancel work, and holds recover within 10 s', async () => {
    const setup = await prepare();
    await stopService('redis');
    const refusedAfterMs = await expectCarriesOnWithoutRedis(setup);
    console.log(`stopped Redis: a new hold was refused after ${refusedAfterMs} ms`);
    expect(refusedAfterMs).toBeLessThan(3000);

    await startService('redis');
    const recoveredMs = await expectHoldsWorkAgain();
    console.log(`stopped Redis: holds worked again ${recoveredMs} ms after Redis was healthy`);
    await expectNoViolations(eventId);
  }, 120_000);

  it('a frozen Redis (paused, so the connection stays open and nothing answers): 503 within a bounded time', async () => {
    const setup = await prepare();
    await pauseServices(['redis']);
    // A paused container keeps its sockets, so a command is written and then never answered: only the command timeout
    // (500 ms) ends the wait. Bounded here at 3 s, with room for one retry.
    const refusedAfterMs = await expectCarriesOnWithoutRedis(setup);
    console.log(`frozen Redis: a new hold was refused after ${refusedAfterMs} ms`);
    expect(refusedAfterMs).toBeLessThan(3000);
    await sleep(3000);
    expect((await hold(eventId, newUser('still'), ['B-2-1'])).status).toBe(503); // it does not turn into a hang

    await run('docker', ['compose', 'unpause', 'redis']);
    await expectHoldsWorkAgain();
    await expectNoViolations(eventId);
  }, 120_000);
});
