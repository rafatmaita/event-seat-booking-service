import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verify } from '../load/verify.ts';
import { db } from '../support/db.js';

// Every case builds a broken state inside one transaction that is always rolled back, so nothing real is touched.
let client: pg.PoolClient;
const eventId = `test-load-verify-${randomUUID()}`;

beforeEach(async () => {
  client = await db.connect();
  await client.query('BEGIN');
  await client.query(`INSERT INTO events (id, name, starts_at, timezone) VALUES ($1, 'T', now(), 'Asia/Amman')`, [
    eventId,
  ]);
  await client.query(
    `INSERT INTO seats (event_id, seat_id, section, row_no, seat_no) VALUES ($1, 'A-1-1', 'A', 1, 1), ($1, 'A-1-2', 'A', 1, 2)`,
    [eventId],
  );
});
afterEach(async () => {
  await client.query('ROLLBACK');
  client.release();
});

/** A confirmed hold with a booking over the seat; the seat itself is left free for the caller to mark. */
async function confirmedBooking(user: string, seatId: string): Promise<string> {
  const { rows } = await client.query(
    `WITH h AS (
       INSERT INTO holds (event_id, user_id, status, created_at, expires_at, ended_at)
       VALUES ($1, $2, 'confirmed', now() - interval '1 minute', now() + interval '9 minutes', now()) RETURNING id),
     b AS (
       INSERT INTO bookings (hold_id, event_id, user_id, confirmed_at) SELECT id, $1, $2, now() FROM h RETURNING id, hold_id),
     hs AS (INSERT INTO hold_seats (hold_id, event_id, seat_id) SELECT hold_id, $1, $3 FROM b),
     bs AS (INSERT INTO booking_seats (booking_id, event_id, seat_id) SELECT id, $1, $3 FROM b)
     SELECT id FROM b`,
    [eventId, user, seatId],
  );
  return rows[0].id;
}

describe('load verify can fail', () => {
  it('reports nothing on an event with no traffic', async () => {
    expect(await verify(client, eventId, [])).toEqual({
      seatsBooked: 0,
      doubleBookings: 0,
      violations: [],
      confirmedWithoutBooking: 0,
    });
  });

  it('counts a confirmed answer whose booking does not exist', async () => {
    const check = await verify(client, eventId, [randomUUID()]);
    expect(check.confirmedWithoutBooking).toBe(1);
  });

  it('counts a booking id that belongs to another event as missing', async () => {
    const bookingId = await confirmedBooking('someone', 'A-1-1');
    expect((await verify(client, eventId, [bookingId])).confirmedWithoutBooking).toBe(0);
    expect((await verify(client, 'test-load-verify-other', [bookingId])).confirmedWithoutBooking).toBe(1);
  });

  it('flags an invariant violation from tests/invariants.sql', async () => {
    await client.query(
      `INSERT INTO holds (event_id, user_id, created_at, expires_at)
       VALUES ($1, 'u', now(), now() + interval '10 minutes')`,
      [eventId],
    );
    const check = await verify(client, eventId, []);
    expect(check.violations.map((v) => v.violation)).toContain('hold_without_seats');
  });

  it('flags booked seats that differ from booking_seats rows', async () => {
    await confirmedBooking('u1', 'A-1-1'); // booking_seats has the seat, seats still says free
    const check = await verify(client, eventId, []);
    expect(check.seatsBooked).toBe(0);
    expect(check.violations.map((v) => v.violation)).toContain('booked_seats_differ_from_booking_seats');
  });

  it('counts a seat with two booking_seats rows once the unique index is out of the way', async () => {
    await client.query('ALTER TABLE booking_seats DROP CONSTRAINT booking_seats_event_id_seat_id_key');
    const first = await confirmedBooking('u1', 'A-1-1');
    await confirmedBooking('u2', 'A-1-1');
    await client.query(`UPDATE seats SET state = 'booked', booking_id = $2 WHERE event_id = $1 AND seat_id = 'A-1-1'`, [
      eventId,
      first,
    ]);
    const check = await verify(client, eventId, []);
    expect(check.doubleBookings).toBe(1);
    expect(check.violations.map((v) => v.violation)).toContain('R1_seat_booked_twice');
  });

  it('flags more booked seats than the event was made with (500 for an event the load run created)', async () => {
    const first = await confirmedBooking('u1', 'A-1-1');
    const second = await confirmedBooking('u2', 'A-1-2');
    await client.query(`UPDATE seats SET state = 'booked', booking_id = $2 WHERE event_id = $1 AND seat_id = 'A-1-1'`, [
      eventId,
      first,
    ]);
    await client.query(`UPDATE seats SET state = 'booked', booking_id = $2 WHERE event_id = $1 AND seat_id = 'A-1-2'`, [
      eventId,
      second,
    ]);
    expect((await verify(client, eventId, [], 2)).violations).toEqual([]);
    expect((await verify(client, eventId, [], 1)).violations.map((v) => v.violation)).toContain(
      'more_booked_seats_than_seats',
    );
  });

  it('flags an event that has other than the expected number of seats', async () => {
    expect((await verify(client, eventId, [], 500)).violations.map((v) => v.violation)).toContain(
      'seat_count_differs_from_expected',
    );
  });
});
