import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { confirm, mustHold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';

// The database must refuse these on its own, whatever the application does.
let eventId: string, otherEventId: string, user: string, holdId: string, bookedHoldId: string, secondHoldId: string, entryId: string;
beforeAll(async () => {
  [eventId, otherEventId, user] = [await createTestEvent(), await createTestEvent(), newUser('schema')];
  holdId = await mustHold(eventId, user, ['A-1-1']);
  const buyer = newUser('buyer');
  bookedHoldId = await mustHold(eventId, buyer, ['A-2-1']);
  await confirm(bookedHoldId, buyer);
  const second = newUser('buyer');
  secondHoldId = await mustHold(eventId, second, ['A-3-1']);
  await confirm(secondHoldId, second); // a second booking, to try to give it A-2-1
  // An entry whose one offer (of B-1-1) was made and has ended: plain inserts, so that nothing else limits the next offer.
  const [entry] = await rows<{ id: string }>(
    `WITH entry AS (
       INSERT INTO waitlist_entries (event_id, user_id, section, seat_count, status, joined_at)
       VALUES ($1, 'waiter', 'B', 1, 'offered', now()) RETURNING id),
     offer AS (
       INSERT INTO holds (event_id, user_id, status, created_at, expires_at, ended_at, waitlist_entry_id)
       SELECT $1, 'waiter', 'expired', now() - interval '20 minutes', now() - interval '10 minutes', now(), id FROM entry
       RETURNING id)
     INSERT INTO hold_seats (hold_id, event_id, seat_id) SELECT id, $1, 'B-1-1' FROM offer
     RETURNING (SELECT id FROM entry) AS id`,
    [eventId],
  );
  if (!entry) throw new Error('the waitlist fixture was not made');
  entryId = entry.id;
});
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
  await dropTestEvent(otherEventId);
});

// The last field, when given, is the constraint that must be the one that refuses (the others check the code only).
const illegal: [string, string, () => unknown[], string?][] = [
  ['R1: a seat held and booked', `UPDATE seats SET booking_id = $2 WHERE event_id = $1 AND seat_id = 'A-1-1'`, () => [eventId, randomUUID()]],
  ['R1: a held seat whose hold does not list it', `UPDATE seats SET state = 'held', hold_id = $2 WHERE event_id = $1 AND seat_id = 'A-1-2'`, () => [eventId, holdId]],
  ['R1: a hold that ends while it still owns seats', `UPDATE holds SET status = 'expired', ended_at = now() WHERE id = $1`, () => [holdId]],
  ['R2: a second active hold', `INSERT INTO holds (event_id, user_id, created_at, expires_at) VALUES ($1, $2, now(), now() + interval '10 minutes')`, () => [eventId, user]],
  ['R4: a hold of 11 minutes', `INSERT INTO holds (event_id, user_id, created_at, expires_at) VALUES ($1, 'x', now(), now() + interval '11 minutes')`, () => [eventId]],
  ['R5: a booking for a hold that is not confirmed', `INSERT INTO bookings (hold_id, event_id, user_id, confirmed_at) VALUES ($1, $2, $3, now())`, () => [holdId, eventId, user]],
  ['R5: a confirmed hold changing again', `UPDATE holds SET status = 'cancelled' WHERE id = $1`, () => [bookedHoldId]],
  ['a hold covering a seat of another event', `INSERT INTO hold_seats (hold_id, event_id, seat_id) VALUES ($1, $2, 'B-1-1')`, () => [holdId, otherEventId]],
  ['a seat id that does not match its position', `UPDATE seats SET row_no = 9 WHERE event_id = $1 AND seat_id = 'B-1-1'`, () => [eventId]],
  [
    'R1: a second booking of a seat',
    `INSERT INTO booking_seats (booking_id, event_id, seat_id)
     SELECT id, event_id, 'A-2-1' FROM bookings WHERE hold_id = $1 AND event_id = $2`,
    () => [secondHoldId, eventId],
    'booking_seats_event_id_seat_id_key',
  ],
  [
    'R7: a second offer for one waitlist entry',
    `INSERT INTO holds (event_id, user_id, status, created_at, expires_at, ended_at, waitlist_entry_id)
     VALUES ($1, 'waiter', 'expired', now() - interval '20 minutes', now() - interval '10 minutes', now(), $2)`,
    () => [eventId, entryId],
    'holds_waitlist_entry_id_key',
  ],
];
it.each(illegal)('refuses %s', async (_name, sql, values, constraint) => {
  // integrity violation, and where a name is given, that very constraint
  await expect(rows(sql, values())).rejects.toMatchObject({ code: expect.stringMatching(/^23/), ...(constraint ? { constraint } : {}) });
});
