import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hold, newUser, request } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, lockEvent, sleep, waitFor } from '../support/db.js';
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

// The waits of one request add up (10 s for a pool connection, then 10 s for the event lock, ...) and can pass the
// gateway's 20 s. Nginx then answers 503 itself and counts a failure of the instance, so one slow answer would take a
// healthy API out of rotation for 5 s. The API answers first, at 15 s (apps/api/src/http/deadline.interceptor.ts).
describe('a request that waits too long for the event lock', () => {
  it('is answered by the API itself in time, and neither instance leaves the rotation', async () => {
    const unlock = await lockEvent(eventId);
    try {
      // Two waves of 20 holds from 20 users each, 10 per instance, against a pool of 10 per instance. Wave one takes every
      // connection and waits for the lock: lock_timeout ends that after 10 s. Wave two, one second later, only gets a
      // connection when wave one lets go, and then waits for the lock another 10 s: 19 s after it was sent, which is
      // past the gateway's own limit when it counts from the start of the request. The budget ends it at 15 s.
      const send = async () => {
        const started = Date.now();
        const answer = await hold(eventId, newUser('stall'), ['A-1-1']);
        return { answer, ms: Date.now() - started };
      };
      const waveOne = Array.from({ length: 20 }, send);
      await sleep(1000);
      const waveTwo = Array.from({ length: 20 }, send);
      const answers = [...(await Promise.all(waveOne)), ...(await Promise.all(waveTwo))];
      for (const { answer, ms } of answers) {
        expect([answer.status, answer.body?.error?.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
        expect(answer.instance, 'an instance of ours answered, not the gateway').toMatch(/^api-[12]$/);
        expect(ms, 'the API answers within its 15 s budget, whatever its waits add up to').toBeLessThan(17_000);
      }
      console.log(`slowest answer after ${Math.max(...answers.map(({ ms }) => ms))} ms`);
    } finally {
      await unlock();
    }

    // Both instances still take part, at once and not only after the 5 s that an eviction would last. The abandoned
    // requests finish as soon as the lock is free; meanwhile the pool of an instance may be busy, so a reply may be a 503
    // of the API, but never one of the gateway.
    const seen = new Set<string>();
    await waitFor(
      'both instances to serve another event',
      async () => {
        const answer = await request('GET', `/events/${otherEventId}`, { user: newUser('other') });
        expect(answer.instance, 'the gateway answered: an instance was taken out').not.toBeNull();
        if (answer.status === 200 && answer.instance) seen.add(answer.instance);
        return seen.size === 2;
      },
      4_000,
    );
    await waitForStack();
    await expectNoViolations(eventId); // abandoned holds may have committed after the 503; they must still be consistent
  }, 90_000);
});
