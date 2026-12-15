import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cancel, joinWaitlist, mustHold, newUser } from '../support/api.js';
import { publishWork, takeOwnDeadLetters, waitForDeadLetter } from '../support/broker.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  holdLock,
  rows,
  waitFor,
  waitUntilQuiet,
} from '../support/db.js';
import { killBothWorkers, restoreWorkers, startBothWorkers } from '../support/services.js';
import { allocationWork, fillSectionE, offersOf } from '../support/waitlist.js';

let eventId: string;
const ownMessages: string[] = []; // every message id this file may have left in booking.dlq
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  await takeOwnDeadLetters((message) => ownMessages.includes(message.properties.messageId));
  await dropTestEvent(eventId);
});
afterAll(restoreWorkers);

describe('R10: messages that cannot be handled end in the dead-letter queue, and nothing is lost', () => {
  it('an unknown version goes straight to the DLQ', async () => {
    await startBothWorkers();
    const messageId = randomUUID();
    ownMessages.push(messageId);
    await publishWork({
      messageId,
      type: 'waitlist.allocate',
      schemaVersion: 99,
      correlationId: null,
      eventId,
      payload: { section: 'A' },
      createdAt: new Date().toISOString(),
    });

    const letter = await waitForDeadLetter(messageId, 5000);

    expect(JSON.parse(letter.content.toString()).schemaVersion).toBe(99);
    // Refused by the consumer at its first delivery, not run out of retries.
    expect(letter.properties.headers).toMatchObject({ 'x-first-death-reason': 'rejected' });
    expect(Number(letter.properties.headers?.['x-delivery-count'] ?? 0)).toBeLessThanOrEqual(1);
  }, 30_000);

  it('a message that keeps failing stops after the delivery limit, then recovers', async () => {
    const seats = ['E-1-1', 'E-1-2'];
    const [owner, waiter] = [newUser('owner'), newUser('waiter')];
    await fillSectionE(eventId, seats);
    const holdId = await mustHold(eventId, owner, seats);
    expect((await joinWaitlist(eventId, waiter, 'E', 2)).status).toBe(201);

    // As in T3: the seats are released with no worker running, then one seat row is locked, so that every allocation
    // attempt waits for it, hits the 10 s lock timeout, rolls back and is retried.
    await killBothWorkers();
    expect((await cancel(holdId, owner)).status).toBe(204);
    const work = await allocationWork(eventId);
    ownMessages.push(work.id);
    const unlockSeat = await holdLock(
      `SELECT 1 FROM seats WHERE event_id = $1 AND seat_id = 'E-1-1' FOR NO KEY UPDATE`,
      [eventId],
    );
    try {
      const workersStarted = Date.now();
      await startBothWorkers();
      const letter = await waitForDeadLetter(work.id, 150_000);

      // Dead-lettered by the delivery limit after its retries (2, 4, 6, 8 and 10 s apart, plus a 10 s lock wait for
      // each attempt), not at once: the death reason and the time say so.
      console.log(
        `dead-lettered after ${Date.now() - workersStarted} ms: ${JSON.stringify(letter.properties.headers)}`,
      );
      expect(letter.properties.headers).toMatchObject({ 'x-first-death-reason': 'delivery_limit' });
      expect(Number(letter.properties.headers?.['x-delivery-count'])).toBeGreaterThanOrEqual(5);
      expect(Date.now() - workersStarted).toBeGreaterThan(30_000);

      // The row is not completed, the seats are still gated and nobody has an offer: the work is still owed.
      const stuck = await allocationWork(eventId);
      expect(stuck.completed_at).toBeNull();
      expect(stuck.last_error).not.toBeNull();
      expect(await offersOf(eventId)).toEqual([]);
      expect(
        await rows(`SELECT DISTINCT state FROM seats WHERE event_id = $1 AND seat_id = ANY ($2)`, [eventId, seats]),
      ).toEqual([{ state: 'handoff' }]);
    } finally {
      await unlockSeat();
    }

    // The reconciler sends the same work again (and a delayed retry may also still be under way): one offer, once.
    await waitFor('the work to complete', async () => (await allocationWork(eventId)).completed_at !== null, 400_000);
    await waitUntilQuiet(eventId);
    const done = await allocationWork(eventId);
    expect(done.resend_count).toBeGreaterThanOrEqual(1);
    expect(await offersOf(eventId)).toEqual([{ user_id: waiter, waitlist_entry_id: expect.any(String), seats }]);
    await expectNoViolations(eventId);
  }, 720_000);
});
