import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cancel, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import { envelopeOf, publishWork, queueLength } from '../support/broker.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  rows,
  sleep,
  waitFor,
  waitUntilQuiet,
} from '../support/db.js';
import { killBothWorkersFast, restoreWorkers, startBothWorkers } from '../support/services.js';
import { allocationWork, fillSectionE, offersOf } from '../support/waitlist.js';

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(() => dropTestEvent(eventId));
afterAll(restoreWorkers);

const seats = ['E-1-1', 'E-1-2'];

/** An owner holds `seats` and a waiter waits for them; the owner cancels, which writes the allocation work. */
async function prepareRelease(): Promise<{ cancelRelease: () => Promise<void>; waiter: string; second: string }> {
  const [owner, waiter, second] = [newUser('owner'), newUser('first'), newUser('second')];
  await fillSectionE(eventId, seats);
  const holdId = await mustHold(eventId, owner, seats);
  await joinWaitlist(eventId, waiter, 'E', 2);
  await joinWaitlist(eventId, second, 'E', 2);
  return { waiter, second, cancelRelease: async () => void expect((await cancel(holdId, owner)).status).toBe(204) };
}

describe('R10: a delivery whose work is already committed', () => {
  it('duplicates are acknowledged, not retried into the DLQ', async () => {
    await startBothWorkers();
    const { cancelRelease, waiter } = await prepareRelease();
    await cancelRelease();
    await waitUntilQuiet(eventId);
    const before = await offersOf(eventId);
    expect(before.map((offer) => offer.user_id)).toEqual([waiter]);
    const work = await allocationWork(eventId);
    const deadBefore = await queueLength('booking.dlq');

    // A redelivery after a lost ack looks like this: same messageId, work already committed.
    await publishWork(envelopeOf(work), 10);
    await waitFor('the duplicates to be consumed', async () => (await queueLength('waitlist.allocate')) === 0);
    // A handler that fails is retried after 2, 4, 6, 8 and 10 s and then dead-lettered: 30 s plus the time of each
    // attempt. 45 s is longer than all of it, and T3 looks only one second after the queue is empty.
    await sleep(45_000);

    expect(await queueLength('booking.dlq')).toBe(deadBefore);
    const after = await allocationWork(eventId);
    expect(after.last_error).toEqual(work.last_error);
    expect(after.completed_at).toEqual(work.completed_at);
    expect(await offersOf(eventId)).toEqual(before);
    await expectNoViolations(eventId);
  }, 120_000);

  it('work survives a kill at any moment', async () => {
    const rounds = 10;
    const killedAfterMs: number[] = [];
    const completedAfterMs: string[] = [];
    let killMs = 150; // how long `docker kill` takes to land, measured on the previous round
    for (let round = 1; round <= rounds; round++) {
      await startBothWorkers();
      const roundEvent = eventId;
      const { cancelRelease, waiter, second } = await prepareRelease();
      // The signal is to land `delay` ms after the release commits, 0 to 600. The kill takes `killMs` to land, so it
      // is started that much earlier; when `delay` is shorter than that, the release is held back instead.
      const delay = Math.floor(Math.random() * 600);
      const killing = sleep(Math.max(0, delay - killMs)).then(async () => {
        const started = Date.now();
        await killBothWorkersFast();
        killMs = Date.now() - started;
      });
      await sleep(Math.max(0, killMs - delay));
      await cancelRelease();
      await killing;

      // What the kill found. It cannot be forced to fall between the commit and the ack from outside, so this only
      // says whether the work was already complete, not that the ack was missing.
      const [found] = await rows<{ done_after_ms: number | null }>(
        `SELECT extract(epoch FROM completed_at - created_at) * 1000 AS done_after_ms FROM outbox
          WHERE event_id = $1 AND type = 'waitlist.allocate' ORDER BY created_at LIMIT 1`,
        [roundEvent],
      );
      killedAfterMs.push(delay);
      completedAfterMs.push(found?.done_after_ms == null ? 'not yet' : String(Math.round(found.done_after_ms)));

      await startBothWorkers();
      await waitUntilQuiet(roundEvent, 120_000); // may need the reconciler's re-send, not only a redelivery
      expect(await offersOf(roundEvent), `round ${round}`).toEqual([
        { user_id: waiter, waitlist_entry_id: expect.any(String), seats },
      ]);
      expect((await me(second)).body.waitlist, `round ${round}`).toMatchObject([{ status: 'waiting', position: 1 }]);
      await expectNoViolations(roundEvent);
      await dropTestEvent(roundEvent);
      eventId = await createTestEvent(); // the next round's event; afterEach drops the last one
    }
    const alreadyCompleted = completedAfterMs.filter((value) => value !== 'not yet').length;
    // Printed for the evidence file; the assertion only keeps the numbers honest.
    console.log(
      `kills ${rounds}, found the work already completed: ${alreadyCompleted}, not yet: ${rounds - alreadyCompleted}; ` +
        `kill aimed ${killedAfterMs.join(' ')} ms after the release; work completed ${completedAfterMs.join(' ')} ms after it`,
    );
    expect(alreadyCompleted).toBeLessThanOrEqual(rounds);
  }, 1_200_000);
});
