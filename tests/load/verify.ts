// The final check of a load run. It reads the database directly, because the API cannot be trusted to judge itself.
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import type { DatabaseCheck } from './report.ts';

const invariantsSql = readFileSync(new URL('../invariants.sql', import.meta.url), 'utf8');

export async function verify(
  db: pg.Pool | pg.PoolClient,
  eventId: string,
  confirmedBookingIds: string[],
  /** How many seats the event must have. The seats table cannot tell: a seat that was never inserted is not counted. */
  expectedSeats?: number,
): Promise<DatabaseCheck> {
  const count = async (sql: string, values: unknown[]) => Number((await db.query(sql, values)).rows[0].n);
  const seatsBooked = await count(`SELECT count(*) AS n FROM seats WHERE event_id = $1 AND state = 'booked'`, [
    eventId,
  ]);
  const seatsTotal = await count(`SELECT count(*) AS n FROM seats WHERE event_id = $1`, [eventId]);
  const bookingSeats = await count(`SELECT count(*) AS n FROM booking_seats WHERE event_id = $1`, [eventId]);
  const doubleBookings = await count(
    `SELECT count(*) AS n FROM (
       SELECT 1 FROM booking_seats WHERE event_id = $1 GROUP BY seat_id HAVING count(*) > 1) d`,
    [eventId],
  );
  const confirmedWithoutBooking = await count(
    `SELECT count(*) AS n FROM unnest($2::uuid[]) AS c(id)
      WHERE NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = c.id AND b.event_id = $1)`,
    [eventId, confirmedBookingIds],
  );
  const violations = (await db.query(invariantsSql, [eventId])).rows.map((row) => ({
    violation: String(row.violation),
    detail: String(row.detail),
  }));
  if (seatsBooked !== bookingSeats) {
    violations.push({
      violation: 'booked_seats_differ_from_booking_seats',
      detail: `${seatsBooked} vs ${bookingSeats}`,
    });
  }
  const capacity = expectedSeats ?? seatsTotal;
  if (seatsBooked > capacity) {
    violations.push({ violation: 'more_booked_seats_than_seats', detail: `${seatsBooked} > ${capacity}` });
  }
  if (expectedSeats !== undefined && seatsTotal !== expectedSeats) {
    violations.push({ violation: 'seat_count_differs_from_expected', detail: `${seatsTotal} vs ${expectedSeats}` });
  }
  return { seatsBooked, doubleBookings, violations, confirmedWithoutBooking };
}
