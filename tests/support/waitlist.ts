import { rows } from './db.js';

/** Every seat of section E is booked, except `open`: only those can be held, released and offered. */
export async function fillSectionE(eventId: string, open: string[]): Promise<void> {
  await rows(
    `WITH s AS (SELECT seat_id FROM seats WHERE event_id = $1 AND section = 'E' AND seat_id <> ALL ($2)),
          h AS (INSERT INTO holds (event_id, user_id, status, created_at, expires_at, ended_at)
                VALUES ($1, 'filler', 'confirmed', now(), now() + interval '10 minutes', now()) RETURNING id),
          hs AS (INSERT INTO hold_seats SELECT h.id, $1, s.seat_id FROM h, s),
          b AS (INSERT INTO bookings (hold_id, event_id, user_id, confirmed_at) SELECT id, $1, 'filler', now() FROM h RETURNING id),
          bs AS (INSERT INTO booking_seats SELECT b.id, $1, s.seat_id FROM b, s)
     UPDATE seats SET state = 'booked', booking_id = b.id FROM b WHERE event_id = $1 AND seat_id IN (SELECT seat_id FROM s)`,
    [eventId, open],
  );
}

/** The offers made from the waitlist, oldest first. */
export const offersOf = (eventId: string) =>
  rows<{ user_id: string; waitlist_entry_id: string; seats: string[] }>(
    `SELECT h.user_id, h.waitlist_entry_id, array_agg(hs.seat_id ORDER BY hs.seat_id) AS seats
       FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
      WHERE h.event_id = $1 AND h.waitlist_entry_id IS NOT NULL
      GROUP BY h.id ORDER BY min(h.created_at), h.user_id`,
    [eventId],
  );

/** The first allocation work item of the event. */
export const allocationWork = async (eventId: string) =>
  (await rows(`SELECT * FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate' ORDER BY created_at LIMIT 1`, [eventId]))[0];
