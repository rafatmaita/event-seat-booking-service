import type { MeResponse } from '@booking/contracts';
import type { Database } from '../client.js';

/** Times are cut to milliseconds, like a JavaScript Date, as the other responses do. */
const TIME = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** The seats of one hold, in seat order. Reads only that hold's rows through the primary key (hold_id, event_id, seat_id). */
const SEAT_IDS = (holdId: string) =>
  `SELECT array_agg(hs.seat_id ORDER BY s.section, s.row_no, s.seat_no) AS ids
     FROM hold_seats hs JOIN seats s ON s.event_id = hs.event_id AND s.seat_id = hs.seat_id
    WHERE hs.hold_id = ${holdId}`;

/**
 * One statement, so the active hold, the bookings and the waitlist agree with each other (SPEC section 6).
 * A hold that ended at or before `t` is not active (section 4.5). `t` is read once for the whole statement.
 */
export async function getMe(db: Database, userId: string): Promise<MeResponse> {
  const [row] = await db.$queryRawUnsafe<MeResponse[]>(
    `WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS t)
     SELECT
       (SELECT jsonb_build_object(
                 'holdId', h.id, 'seatIds', si.ids,
                 'expiresAt', to_char(h.expires_at AT TIME ZONE 'UTC', ${TIME}),
                 'fromWaitlist', h.waitlist_entry_id IS NOT NULL)
          FROM holds h, clock,
               LATERAL (${SEAT_IDS('h.id')}) si
         WHERE h.user_id = $1::text AND h.status = 'active' AND h.expires_at > clock.t
         ORDER BY h.created_at DESC LIMIT 1) AS "activeHold",
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                          'bookingId', b.id, 'seatIds', si.ids,
                          'confirmedAt', to_char(b.confirmed_at AT TIME ZONE 'UTC', ${TIME}))
                        ORDER BY b.confirmed_at, b.id)
                   FROM bookings b, LATERAL (${SEAT_IDS('b.hold_id')}) si
                  WHERE b.user_id = $1::text), '[]'::jsonb) AS bookings,
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                          'entryId', w.id, 'section', w.section, 'count', w.seat_count, 'status', w.status,
                          'position', CASE WHEN w.status = 'waiting' THEN
                            (SELECT count(*) FROM waitlist_entries p
                              WHERE p.event_id = w.event_id AND p.section = w.section
                                AND p.status = 'waiting' AND p.seq <= w.seq)::int END)
                        ORDER BY w.seq)
                   FROM waitlist_entries w, clock
                  WHERE w.user_id = $1::text
                    AND (w.status = 'waiting'
                         OR (w.status = 'offered' AND EXISTS (
                               SELECT 1 FROM holds o
                                WHERE o.waitlist_entry_id = w.id AND o.status = 'active' AND o.expires_at > clock.t)))),
                '[]'::jsonb) AS waitlist`,
    userId,
  );
  if (!row) throw new Error('the database returned no answer for /me');
  return row;
}
