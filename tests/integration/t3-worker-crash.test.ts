import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import amqp from 'amqplib';
import { cancel, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, holdLock, rows, sleep, waitFor, waitUntilQuiet } from '../support/db.js';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(() => dropTestEvent(eventId));
afterAll(() => startWorkers()); // never leave the stack without workers, even after a failure

const offers = () =>
  rows<{ user_id: string; waitlist_entry_id: string; seats: string[] }>(
    `SELECT h.user_id, h.waitlist_entry_id, array_agg(hs.seat_id ORDER BY hs.seat_id) AS seats
       FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
      WHERE h.event_id = $1 AND h.waitlist_entry_id IS NOT NULL
      GROUP BY h.id ORDER BY min(h.created_at), h.user_id`,
    [eventId],
  );
const allocation = async () =>
  (await rows(`SELECT * FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate' ORDER BY created_at LIMIT 1`, [eventId]))[0];

/** Book every seat of section E except the two that the test releases, so that only one pair can be offered. */
async function fillSectionE(exceptSeats: string[]): Promise<void> {
  await rows(
    `WITH s AS (SELECT seat_id FROM seats WHERE event_id = $1 AND section = 'E' AND seat_id <> ALL ($2)),
          h AS (INSERT INTO holds (event_id, user_id, status, created_at, expires_at, ended_at)
                VALUES ($1, 'filler', 'confirmed', now(), now() + interval '10 minutes', now()) RETURNING id),
          hs AS (INSERT INTO hold_seats SELECT h.id, $1, s.seat_id FROM h, s),
          b AS (INSERT INTO bookings (hold_id, event_id, user_id, confirmed_at) SELECT id, $1, 'filler', now() FROM h RETURNING id),
          bs AS (INSERT INTO booking_seats SELECT b.id, $1, s.seat_id FROM b, s)
     UPDATE seats SET state = 'booked', booking_id = b.id FROM b WHERE event_id = $1 AND seat_id IN (SELECT seat_id FROM s)`,
    [eventId, exceptSeats],
  );
}

describe('T3: a worker dies while giving released seats to the waitlist', () => {
  it('SIGKILL after the first write and before commit: rolled back, then offered exactly once', async () => {
    const seats = ['E-1-1', 'E-1-2'];
    const [owner, first, second] = [newUser('owner'), newUser('first'), newUser('second')];
    await fillSectionE(seats);
    const holdId = await mustHold(eventId, owner, seats);
    expect((await joinWaitlist(eventId, first, 'E', 2)).body.position).toBe(1);
    expect((await joinWaitlist(eventId, second, 'E', 2)).body.position).toBe(2);

    // Freeze the worker at an exact point without any test code in the worker: it inserts the offer hold,
    // then blocks updating a seat row that this test has locked.
    await killWorkers();
    expect((await cancel(holdId, owner)).status).toBe(204);
    const unlockSeat = await holdLock(
      `SELECT 1 FROM seats WHERE event_id = $1 AND seat_id = 'E-1-1' FOR NO KEY UPDATE`, [eventId]);
    try {
      await startWorkers();
      await waitFor('a worker to block after its first write', async () =>
        (await rows(
          `SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid
            WHERE a.wait_event_type = 'Lock' AND a.query ILIKE '%update%seats%'
              AND l.relation = 'holds'::regclass AND l.mode = 'RowExclusiveLock' AND l.granted`)).length > 0, 60_000);
      await killWorkers();
    } finally {
      await unlockSeat();
    }

    // Nothing from the dead worker survives, and the work is still owed.
    await sleep(500);
    expect(await offers()).toEqual([]);
    expect((await allocation()).completed_at).toBeNull();
    expect(await rows(`SELECT DISTINCT state FROM seats WHERE event_id = $1 AND seat_id = ANY ($2)`, [eventId, seats])).toEqual([
      { state: 'handoff' },
    ]);

    await startWorkers();
    await waitUntilQuiet(eventId, 90_000); // may need the reconciler's re-send, not only a broker redelivery
    expect(await offers()).toEqual([{ user_id: first, waitlist_entry_id: expect.any(String), seats }]);
    expect((await me(first)).body.activeHold).toMatchObject({ seatIds: seats, fromWaitlist: true });
    expect((await me(second)).body.waitlist).toMatchObject([{ status: 'waiting', position: 1 }]);
    await expectNoViolations(eventId);
  }, 240_000);

  it('the same message delivered again after commit (crash before ack) has no effect', async () => {
    const seats = ['E-1-1', 'E-1-2'];
    const [owner, first, second] = [newUser('owner'), newUser('first'), newUser('second')];
    await fillSectionE(seats);
    const holdId = await mustHold(eventId, owner, seats);
    await joinWaitlist(eventId, first, 'E', 2);
    await joinWaitlist(eventId, second, 'E', 2);
    await cancel(holdId, owner);
    await waitUntilQuiet(eventId);
    const before = await offers();
    expect(before.map((o) => o.user_id)).toEqual([first]);

    // Redelivery after a lost ack looks exactly like this: same messageId, work already committed.
    const work = await allocation();
    const connection = await amqp.connect(env.amqpUrl);
    const channel = await connection.createConfirmChannel();
    const deadLetters = async () => (await channel.checkQueue('booking.dlq')).messageCount;
    const deadBefore = await deadLetters();
    const envelope = {
      messageId: work.id, type: work.type, schemaVersion: work.schema_version, correlationId: work.correlation_id,
      eventId: work.event_id, payload: work.payload, createdAt: work.created_at,
    };
    for (let i = 0; i < 10; i++) {
      channel.publish('booking.commands.v1', 'waitlist.allocate', Buffer.from(JSON.stringify(envelope)), {
        messageId: work.id, type: work.type, persistent: true, contentType: 'application/json',
      });
    }
    await channel.waitForConfirms();
    await waitFor('the duplicates to be consumed', async () => (await channel.checkQueue('waitlist.allocate')).messageCount === 0);
    await sleep(1_000);
    // An empty queue is not proof of success. A refused message is dead-lettered at once; one whose handler throws waits
    // for a delayed retry, and shows up as last_error. The slow check after all retries is in tests/resilience.
    expect(await deadLetters()).toBe(deadBefore);
    expect((await allocation()).last_error).toEqual(work.last_error);
    await connection.close();

    expect(await offers()).toEqual(before);
    expect((await allocation()).completed_at).toEqual(work.completed_at);
    await expectNoViolations(eventId);
  }, 60_000);
});
