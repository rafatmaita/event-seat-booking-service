import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queueLength } from '../support/broker.js';
import { cancel, hold, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  holdLock,
  lockEvent,
  rows,
  sleep,
  waitFor,
  waitUntilQuiet,
} from '../support/db.js';
import { env } from '../support/env.js';
import { killBothWorkers, pauseServices, restoreWorkers, startBothWorkers } from '../support/services.js';
import { fillSectionE, offersOf } from '../support/waitlist.js';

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

describe('a process that freezes while it holds the event lock', () => {
  it('a frozen worker cannot block sales', async () => {
    const seats = ['E-1-1', 'E-1-2'];
    const [owner, waiter, buyer] = [newUser('owner'), newUser('waiter'), newUser('buyer')];
    await fillSectionE(eventId, seats);
    const holdId = await mustHold(eventId, owner, seats);
    expect((await joinWaitlist(eventId, waiter, 'E', 2)).status).toBe(201);

    // As in T3, a worker is stopped in the middle of the allocation: it holds the event lock and waits for a seat row.
    await killBothWorkers();
    expect((await cancel(holdId, owner)).status).toBe(204);
    const unlockSeat = await holdLock(
      `SELECT 1 FROM seats WHERE event_id = $1 AND seat_id = 'E-1-1' FOR NO KEY UPDATE`,
      [eventId],
    );
    try {
      await startBothWorkers();
      await waitFor(
        'a worker to block on the seat',
        async () =>
          (
            await rows(
              `SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid
            WHERE a.wait_event_type = 'Lock' AND a.query ILIKE '%update%seats%'
              AND l.relation = 'holds'::regclass AND l.mode = 'RowExclusiveLock' AND l.granted`,
            )
          ).length > 0,
        60_000,
      );
      await pauseServices(env.workers); // the worker is frozen with its transaction open
    } finally {
      await unlockSeat(); // the frozen worker's statement can finish now, but nothing sends it the next one
    }

    // The database ends the idle transaction after 5 s, and with it the event lock.
    const started = Date.now();
    const response = await hold(eventId, buyer, ['A-1-1']);
    expect(response.status).toBe(201);
    const waitedMs = Date.now() - started;
    console.log(`the hold on another seat waited ${waitedMs} ms for the frozen worker's event lock`);
    expect(waitedMs).toBeGreaterThan(2000); // otherwise the frozen worker never held the lock and nothing was shown
    expect(waitedMs).toBeLessThan(10_000);

    await restoreWorkers(); // unpauses; the broker may have dropped the frozen connections, which the workers repair
    await waitUntilQuiet(eventId, 240_000);
    expect(await offersOf(eventId)).toEqual([{ user_id: waiter, waitlist_entry_id: expect.any(String), seats }]);
    expect((await me(waiter)).body.activeHold).toMatchObject({ seatIds: seats, fromWaitlist: true });
    expect((await me(buyer)).body.activeHold).toMatchObject({ seatIds: ['A-1-1'] });
    await expectNoViolations(eventId);
  }, 360_000);

  it('a request that cannot get the lock returns 503 and changes nothing', async () => {
    await startBothWorkers();
    const user = newUser('blocked');
    const unlock = await lockEvent(eventId);
    // The request starts now and the lock is let go after 12 s, whatever the request did: an answer after the 10 s lock
    // timeout is a 503, and a request that went on waiting would have got the lock and a 201.
    const request = hold(eventId, user, ['A-1-1']);
    const unlocking = sleep(12_000).then(unlock);
    let response;
    try {
      response = await request;
    } finally {
      await unlocking;
    }
    console.log(`the request was answered with ${response.status} while the lock was held for 12 s`);

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(await rows(`SELECT 1 FROM holds WHERE event_id = $1 AND user_id = $2`, [eventId, user])).toEqual([]);
    expect(await rows(`SELECT DISTINCT state FROM seats WHERE event_id = $1`, [eventId])).toEqual([{ state: 'free' }]);
    expect((await hold(eventId, user, ['A-1-1'])).status).toBe(201); // nothing was left behind that gets in the way
    await expectNoViolations(eventId);
  }, 60_000);
});
