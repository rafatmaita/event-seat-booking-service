import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cancel, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import { queueLength } from '../support/broker.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  holdLock,
  rows,
  sleep,
  waitFor,
  waitUntilQuiet,
} from '../support/db.js';
import { env } from '../support/env.js';
import { exitOf, killBothWorkers, restoreServices, startBothWorkers, stopServices } from '../support/services.js';
import { allocationWork, fillSectionE, offersOf } from '../support/waitlist.js';

const GRACE_MS = 30_000; // stop_grace_period of the workers in compose.yaml

let eventId: string;
let deadLettersBefore: number;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  try {
    await restoreServices(env.workers);
  } finally {
    await dropTestEvent(eventId);
  }
});
afterAll(async () => expect(await queueLength('booking.dlq')).toBe(deadLettersBefore));

const seats = ['E-1-1', 'E-1-2'];

/**
 * The state of T3: the seats are released while no worker runs, a seat row is locked, and the workers start. An
 * allocation is then pending and in the hands of a worker, which waits for the seat. Returns the way to let it go.
 */
async function pendingAllocation() {
  const [owner, waiter] = [newUser('owner'), newUser('waiter')];
  await fillSectionE(eventId, seats);
  const holdId = await mustHold(eventId, owner, seats);
  expect((await joinWaitlist(eventId, waiter, 'E', 2)).status).toBe(201);
  await killBothWorkers();
  expect((await cancel(holdId, owner)).status).toBe(204);
  const unlockSeat = await holdLock(`SELECT 1 FROM seats WHERE event_id = $1 AND seat_id = 'E-1-1' FOR NO KEY UPDATE`, [
    eventId,
  ]);
  try {
    await startBothWorkers();
    await waitFor(
      'a worker to wait for the seat',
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
  } catch (error) {
    await unlockSeat();
    throw error;
  }
  return { waiter, unlockSeat };
}

async function expectBothExitedCleanly(stoppedAfterMs: number): Promise<void> {
  expect(stoppedAfterMs).toBeLessThan(GRACE_MS); // SIGKILL after the grace period would be exit code 137
  for (const name of env.workers) expect((await exitOf(name)).code, name).toBe(0);
}

describe('R10: workers stopped with docker compose stop', () => {
  it('the allocation in hand is given back; both exit with code 0 within the grace period; after a start it completes once', async () => {
    const { waiter, unlockSeat } = await pendingAllocation();
    let stopMs: number;
    try {
      stopMs = await stopServices(env.workers); // the seat stays locked: the handler in hand runs into the 10 s lock timeout
    } finally {
      await unlockSeat();
    }
    console.log(`both workers stopped after ${stopMs} ms while an allocation was waiting for a seat`);
    await expectBothExitedCleanly(stopMs);
    expect((await allocationWork(eventId)).completed_at).toBeNull(); // nothing was lost, and nothing was done halfway
    expect(await offersOf(eventId)).toEqual([]);

    await startBothWorkers();
    await waitUntilQuiet(eventId, 120_000);
    await waitFor(
      'the allocation to complete',
      async () => (await allocationWork(eventId)).completed_at !== null,
      120_000,
    );
    expect(await offersOf(eventId)).toEqual([{ user_id: waiter, waitlist_entry_id: expect.any(String), seats }]);
    expect((await me(waiter)).body.activeHold).toMatchObject({ seatIds: seats, fromWaitlist: true });
    // The offer is a hold with its own expiry work, which stays pending for ten minutes; the allocation items are done.
    expect(
      await rows(`SELECT 1 FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate' AND completed_at IS NULL`, [
        eventId,
      ]),
    ).toEqual([]);
    await expectNoViolations(eventId);
  }, 300_000);

  it('an allocation that can finish while the workers drain is finished before they exit', async () => {
    const { waiter, unlockSeat } = await pendingAllocation();
    const stopping = stopServices(env.workers);
    await sleep(2000); // SIGTERM has arrived: the consumers are cancelled and the worker waits for its handler
    await unlockSeat();
    const stopMs = await stopping;
    console.log(`both workers stopped after ${stopMs} ms, the allocation finishing while they drained`);
    await expectBothExitedCleanly(stopMs);
    expect((await allocationWork(eventId)).completed_at).not.toBeNull(); // done by a worker that was already stopping
    expect(await offersOf(eventId)).toEqual([{ user_id: waiter, waitlist_entry_id: expect.any(String), seats }]);

    await startBothWorkers();
    await waitUntilQuiet(eventId, 60_000);
    await sleep(3000); // a copy that came back after the start would show here
    expect(await offersOf(eventId)).toHaveLength(1);
    await expectNoViolations(eventId);
  }, 300_000);
});
