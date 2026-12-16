import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hold, me, newUser, request, seatMap } from '../support/api.js';
import { queueLength } from '../support/broker.js';
import { createTestEvent, dropTestEvent, expectNoViolations, expireIn, rows, sleep, waitFor } from '../support/db.js';
import { env } from '../support/env.js';
import { restoreServices, startService, startTimes, stopService, waitForStack } from '../support/services.js';

const run = promisify(execFile);

let eventId: string;
let deadLettersBefore: number;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  try {
    await restoreServices(['postgres']);
    await waitForStack();
  } finally {
    await dropTestEvent(eventId);
  }
});
afterAll(async () => expect(await queueLength('booking.dlq')).toBe(deadLettersBefore));

interface Answer {
  what: string;
  status: number | 'network error';
  code?: string;
  at: number;
}

describe('SPEC 4.1 and 6: PostgreSQL restarts while the application runs', () => {
  it.each([
    ['a restart', () => run('docker', ['compose', 'restart', 'postgres']).then(() => undefined)],
    [
      'a stop of 6 s and a start',
      async () => {
        await stopService('postgres');
        await sleep(6000);
        await startService('postgres');
      },
    ],
  ])(
    '%s: every answer is 503 or a normal result, never 500; requests work again within 30 s; no process is restarted',
    async (_name, interrupt) => {
      const watched = ['api-1', 'api-2', ...env.workers];
      const startedBefore = await startTimes(watched);
      const started = Date.now();
      const answers: Answer[] = [];

      // Three kinds of request, all the time: a read of the seat map, a read of /me, and a new hold by a new user.
      let running = true;
      let next = 0;
      const record = async (
        what: string,
        send: () => Promise<{ status: number; body?: { error?: { code?: string } } }>,
      ) => {
        try {
          const response = await send();
          answers.push({ what, status: response.status, code: response.body?.error?.code, at: Date.now() - started });
        } catch {
          answers.push({ what, status: 'network error', at: Date.now() - started });
        }
      };
      const loop = async (lane: number) => {
        while (running) {
          const user = newUser(`load${lane}`);
          const seat = `A-${1 + (next++ % 10)}-${1 + (next % 10)}`;
          await Promise.all([
            record('seats', () => seatMap(eventId, user)),
            record('me', () => me(user)),
            record('hold', () => hold(eventId, user, [seat])),
          ]);
          await sleep(50);
        }
      };
      const lanes = [0, 1, 2].map((lane) => loop(lane));

      // Set in the try block; when it fails, the test fails there and these are never read.
      let restartBegan!: number;
      let restartEnded!: number;
      let recovered!: number;
      try {
        await sleep(2000); // a normal stretch before
        restartBegan = Date.now() - started;
        await interrupt();
        restartEnded = Date.now() - started;

        // Requests work again within 30 s of the restart command's return.
        recovered = await waitFor(
          'a new hold to succeed',
          async () => (await hold(eventId, newUser('after'), ['E-9-9'])).status === 201,
          30_000,
        ).then(() => Date.now() - started);
        await sleep(2000);
      } finally {
        // Also when the restart or the wait fails: the lanes must not go on sending into the next test.
        running = false;
        await Promise.all(lanes);
      }

      const during = answers.filter((answer) => answer.at >= restartBegan && answer.at <= recovered);
      const summary = new Map<string, number>();
      for (const answer of during) {
        const key = `${answer.what} ${answer.status}${answer.code ? ` ${answer.code}` : ''}`;
        summary.set(key, (summary.get(key) ?? 0) + 1);
      }
      console.log(
        `restart ran from ${restartBegan} to ${restartEnded} ms, a hold worked again at ${recovered} ms; ` +
          `answers in that time: ${JSON.stringify(Object.fromEntries([...summary].sort()))}`,
      );
      expect(answers.filter((answer) => answer.status === 500)).toEqual([]);
      expect(answers.filter((answer) => answer.status === 'network error')).toEqual([]);
      for (const answer of answers) {
        if (answer.status === 503) expect(answer.code).toBe('SERVICE_UNAVAILABLE');
      }
      expect(during.some((answer) => answer.status === 503)).toBe(true); // otherwise the restart was not noticed at all
      expect(recovered - restartEnded).toBeLessThan(30_000);

      // The worker's relay and consumers use the database too: an expiry that is due after the restart still runs, with
      // no worker restarted.
      const user = newUser('late');
      const lateHold = (await hold(eventId, user, ['E-9-8'])).body.holdId as string;
      await expireIn(lateHold, 500);
      await waitFor(
        'the worker to expire the hold',
        async () =>
          (await rows<{ status: string }>(`SELECT status FROM holds WHERE id = $1::uuid`, [lateHold]))[0]?.status ===
          'expired',
        60_000,
      );
      expect(await startTimes(watched)).toEqual(startedBefore);
      const health = await request('GET', '/health');
      expect(health.body).toEqual({ status: 'ok', database: 'up', redis: 'up' });
      await expectNoViolations(eventId);
    },
    240_000,
  );
});
