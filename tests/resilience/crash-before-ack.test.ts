import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { killBothWorkersFast, restoreWorkers, startBothWorkers, workerDeathTimes } from '../support/services.js';
import { allocationWork, fillSectionE, offersOf } from '../support/waitlist.js';

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(() => dropTestEvent(eventId));
// Workers first (never leave one paused or dead, even after a failure), then nothing may have reached the DLQ.
let deadLettersBefore = 0;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
afterAll(async () => {
  try {
    await restoreWorkers();
  } finally {
    expect(await queueLength('booking.dlq')).toBe(deadLettersBefore);
  }
});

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
    // Every counted kill must have taken effect (State.FinishedAt of the containers) after the release had committed
    // and at most WINDOW_MS after it. A round that misses is still checked for lost work but is not counted. The test
    // goes on until it has ROUNDS counted kills, UNFINISHED of them before the work was completed, or MAX_ROUNDS are
    // used up. Work is completed within about 200 ms, so every second round aims inside the first 250 ms instead of 600.
    const ROUNDS = 10;
    const UNFINISHED = 1;
    const MAX_ROUNDS = 40;
    const WINDOW_MS = 650;
    const counted: Landing[] = [];
    const skipped: string[] = [];
    // How long `docker kill` takes from start to the death of the last container, and how long after the start of the
    // cancel request the release row is created. Both are measured on each round and used for the next.
    let killLeadMs = 400;
    let releaseLeadMs = 30;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const enough = counted.length >= ROUNDS && counted.filter((one) => one.unfinished).length >= UNFINISHED;
      if (enough) break;
      await startBothWorkers();
      const roundEvent = eventId;
      const { cancelRelease, waiter, second } = await prepareRelease();
      const offsetMs = await clockOffsetMs(); // database clock minus this machine's clock; Docker runs on the same clock

      // The kill is to take effect `aim` ms after the release row is created, 0 to 600. `docker kill` takes
      // `killLeadMs` to take effect, so it is started that much earlier; when `aim` is shorter than that, the release
      // is held back instead.
      const aim = Math.floor(Math.random() * (round % 2 ? 250 : 600));
      const now = Date.now();
      const killAt = Math.max(now, now + aim + releaseLeadMs - killLeadMs);
      const cancelAt = killAt + killLeadMs - releaseLeadMs - aim;
      let killStarted = 0;
      let cancelStarted = 0;
      let cancelReturned = 0;
      const killing = sleep(killAt - Date.now()).then(async () => {
        killStarted = Date.now();
        await killBothWorkersFast();
      });
      const cancelling = sleep(cancelAt - Date.now()).then(async () => {
        cancelStarted = Date.now();
        await cancelRelease();
        cancelReturned = Date.now();
      });
      await Promise.all([killing, cancelling]);

      // What the kill found, read before the workers are started again. The kill cannot be forced from outside to fall
      // between the commit and the ack, so this only says whether the work was already complete, not that the ack was
      // missing.
      const [found] = await rows<{ created: number; published: number | null; completed: number | null }>(
        `SELECT extract(epoch FROM created_at) * 1000 AS created, extract(epoch FROM published_at) * 1000 AS published,
                extract(epoch FROM completed_at) * 1000 AS completed
           FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate' ORDER BY created_at LIMIT 1`,
        [roundEvent],
      );
      const deaths = await workerDeathTimes();
      const first = Math.min(...deaths);
      const last = Math.max(...deaths);
      const landing: Landing = {
        aim,
        afterRelease: Math.round(first - found!.created),
        afterReleaseLast: Math.round(last - found!.created),
        afterConfirmed: Math.round(first - (cancelReturned + offsetMs)),
        completedAfter: found!.completed == null ? null : Math.round(found!.completed - found!.created),
        unfinished: found!.completed == null || found!.completed > last,
        inFlight:
          found!.published != null &&
          found!.published <= first &&
          (found!.completed == null || found!.completed > last),
      };
      killLeadMs = Math.max(0, last - offsetMs - killStarted);
      releaseLeadMs = Math.max(0, found!.created - offsetMs - cancelStarted);
      // Counted only when the release had returned (so it had committed) before the first container died.
      if (landing.afterConfirmed > 0 && landing.afterReleaseLast <= WINDOW_MS) counted.push(landing);
      else skipped.push(`round ${round}: ${describeLanding(landing)}`);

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
    const hit = counted.filter((one) => one.unfinished).length;
    const sent = counted.filter((one) => one.inFlight).length;
    // Printed for the evidence file. All times are ms after the release row was created, by the database clock, and
    // the moments of death are the containers' own State.FinishedAt.
    console.log(
      `counted kills ${counted.length}, took effect before the work was completed: ${hit}, after: ${counted.length - hit} (of which sent to the broker and not completed: ${sent}); ` +
        `not counted ${skipped.length}\n` +
        counted.map((one, index) => `  kill ${index + 1}: ${describeLanding(one)}`).join('\n') +
        (skipped.length ? `\n  not counted:\n    ${skipped.join('\n    ')}` : ''),
    );
    // Every counted kill took effect after the release had returned and within the window ...
    for (const one of counted) {
      expect(one.afterConfirmed).toBeGreaterThan(0);
      expect(one.afterReleaseLast).toBeLessThanOrEqual(WINDOW_MS);
    }
    expect(counted.length).toBeGreaterThanOrEqual(ROUNDS);
    // ... and the kills were not all too early or too late: at least one found the work not yet completed.
    expect(hit).toBeGreaterThanOrEqual(UNFINISHED);
  }, 2_700_000);
});

interface Landing {
  aim: number;
  /** Death of the first container, ms after the release row was created. */
  afterRelease: number;
  /** Death of the last container. */
  afterReleaseLast: number;
  /** Death of the first container, ms after the cancel request had returned (the release had committed). */
  afterConfirmed: number;
  completedAfter: number | null;
  /** The work was not completed when both containers were dead (it may not even have been sent yet). */
  unfinished: boolean;
  /** Sent to the broker and not completed: the narrow window in which a worker holds the message. */
  inFlight: boolean;
}

const describeLanding = (one: Landing): string =>
  `aimed ${one.aim}, first container dead ${one.afterRelease} and last ${one.afterReleaseLast} ms after the release ` +
  `(${one.afterConfirmed} ms after the cancel returned), in flight: ${one.inFlight}, work ${one.completedAfter == null ? 'not completed' : `completed ${one.completedAfter} ms after it`}`;

/** Database clock minus this machine's clock, in ms, from a query that is timed on both sides. */
async function clockOffsetMs(): Promise<number> {
  const before = Date.now();
  const [row] = await rows<{ now: number }>(`SELECT extract(epoch FROM clock_timestamp()) * 1000 AS now`);
  return row!.now - (before + Date.now()) / 2;
}
