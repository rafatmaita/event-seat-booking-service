import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hold, newUser, request } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, holdLock, lockEvent, sleep } from '../support/db.js';
import { waitForStack } from '../support/services.js';

let eventId: string;
let otherEventId: string;
beforeEach(async () => {
  eventId = await createTestEvent();
  otherEventId = await createTestEvent();
});
afterEach(async () => {
  await waitForStack();
  await dropTestEvent(eventId);
  await dropTestEvent(otherEventId);
});

// The waits of one request add up and can pass the gateway's 20 s: up to 10 s for a pool connection, 10 s for the key lock
// and 10 s for the event lock. Nginx then answers 503 itself and counts a failure of the instance (max_fails=1), so one slow
// answer would take a healthy API out of rotation for 5 s. The API answers first, at 15 s
// (apps/api/src/http/deadline.interceptor.ts).
//
// Timeline (t0 = the event lock and both key locks are held; every instance has a pool of 10):
//   t0        20 plain holds, 10 per instance, take every pool connection and wait for the event lock (10 s lock_timeout).
//   t0+0.5 s  two keyed holds, one per instance: their stored-answer lookup waits for a pool connection.
//   t0+10 s   the plain holds fail with 503 and let go. The keyed holds get their connection and wait for the key lock.
//   t0+13 s   the test frees the key locks. The keyed holds now wait for the event lock, which stays held.
//   Without the budget they would end at about t0+23 s, 22.5 s after they were sent: Nginx gives up at 20 s. With the
//   budget the API answers at 15 s. While the event lock is STILL held, both instances must serve another event.
describe('a request that waits too long for a pool connection, the key lock and the event lock', () => {
  it('is answered by the API itself in time, and both instances keep serving while the lock is held', async () => {
    const unlockEvent = await lockEvent(eventId);
    const keyLock = (user: string, key: string) =>
      holdLock('SELECT pg_advisory_xact_lock(hashtextextended($1::text || chr(31) || $2::text, 0))', [user, key]);
    const keyed = [1, 2].map(() => ({ user: newUser('stall'), key: randomUUID() }));
    const unlockKeys = await Promise.all(keyed.map(({ user, key }) => keyLock(user, key)));
    try {
      const timed = async (send: () => ReturnType<typeof hold>) => {
        const started = Date.now();
        const answer = await send();
        return { answer, ms: Date.now() - started };
      };
      const plain = Array.from({ length: 20 }, () => timed(() => hold(eventId, newUser('stall'), ['A-1-1'])));
      await sleep(500);
      const slow = keyed.map(({ user, key }) => timed(() => hold(eventId, user, ['A-1-1'], key)));
      await sleep(12_500);
      await Promise.all(unlockKeys.map((unlock) => unlock()));

      const answers = await Promise.all(slow);
      const instances = new Set<string | null>();
      for (const { answer, ms } of answers) {
        expect(
          [answer.status, answer.body?.error?.code, answer.instance],
          'the API answered, not the gateway (which sends no X-Instance-Id)',
        ).toEqual([503, 'SERVICE_UNAVAILABLE', expect.stringMatching(/^api-[12]$/)]);
        expect(ms, 'the wait chain really used the whole budget').toBeGreaterThanOrEqual(14_000);
        expect(ms, 'the API answers within its 15 s budget, whatever its waits add up to').toBeLessThan(17_000);
        instances.add(answer.instance);
      }
      expect([...instances].sort(), 'one slow request on each instance').toEqual(['api-1', 'api-2']);
      console.log(`slow keyed answers after ${answers.map(({ ms }) => ms).join(' and ')} ms`);

      // The event lock is still held and the two abandoned holds still wait for it (one connection each). Another event
      // is served by both instances, with no answer from the gateway: nothing was taken out of rotation.
      const seen: string[] = [];
      for (let i = 0; i < 6; i++) {
        const answer = await request('GET', `/events/${otherEventId}`, { user: newUser('other') });
        expect([answer.status, answer.instance], 'the gateway answered, or an instance is out').toEqual([
          200,
          expect.stringMatching(/^api-[12]$/),
        ]);
        seen.push(answer.instance as string);
      }
      expect([...new Set(seen)].sort()).toEqual(['api-1', 'api-2']);

      for (const { answer } of await Promise.all(plain)) expect(answer.status).toBe(503);
    } finally {
      await Promise.all(unlockKeys.map((unlock) => unlock())); // a second call does nothing
      await unlockEvent();
    }
    await waitForStack();
    await expectNoViolations(eventId); // abandoned holds may have committed after the 503; they must still be consistent
  }, 90_000);
});
