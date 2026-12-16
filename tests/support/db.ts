import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { expect } from 'vitest';
import { env } from './env.js';

export const db = new pg.Pool({ connectionString: env.databaseUrl, max: 5 });
// A restart of PostgreSQL ends the idle clients with an error event; unhandled, it would end the test process.
db.on('error', () => {});
const invariantsSql = readFileSync(new URL('../invariants.sql', import.meta.url), 'utf8');

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function rows<T extends pg.QueryResultRow = any>(sql: string, values: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, values)).rows;
}

/** A private event with 500 free seats. Tests never touch the seeded Summer Concert. */
export async function createTestEvent(): Promise<string> {
  const id = `test-${randomUUID()}`;
  await db.query(
    `INSERT INTO events (id, name, starts_at, timezone)
     VALUES ($1, 'Test Event', timestamp '2027-06-20 20:00' AT TIME ZONE 'Asia/Amman', 'Asia/Amman')`,
    [id],
  );
  await db.query(
    `INSERT INTO seats (event_id, seat_id, section, row_no, seat_no)
     SELECT $1, s || '-' || r || '-' || n, s, r, n
       FROM unnest(ARRAY['A','B','C','D','E']) s, generate_series(1, 10) r, generate_series(1, 10) n`,
    [id],
  );
  return id;
}

/** Removes only what createTestEvent made. Refuses any id that is not a test event. */
export async function dropTestEvent(eventId: string): Promise<void> {
  if (!eventId.startsWith('test-')) throw new Error(`refusing to delete non-test event ${eventId}`);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE', [eventId]);
    await client.query(`UPDATE seats SET state = 'free', hold_id = NULL, booking_id = NULL WHERE event_id = $1`, [eventId]);
    for (const table of ['outbox', 'booking_seats', 'bookings', 'hold_seats', 'holds', 'waitlist_entries', 'seats']) {
      await client.query(`DELETE FROM ${table} WHERE event_id = $1`, [eventId]);
    }
    await client.query('DELETE FROM events WHERE id = $1', [eventId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function expectNoViolations(eventId: string): Promise<void> {
  expect(await rows(invariantsSql, [eventId])).toEqual([]);
}

/**
 * Moves an active hold so that it expires `ms` from now by the database clock.
 * created_at moves with it, so the hold still lasts exactly 10 minutes and no production TTL changes.
 * `workDelayMs` keeps the expiry work from workers for longer, like a slow or restarted worker. It is set in the
 * same statement, so no worker can ever see the hold overdue and its work due at once.
 */
export async function expireIn(holdId: string, ms: number, workDelayMs = 0): Promise<void> {
  await db.query(
    `WITH moved AS (
       UPDATE holds h SET created_at = d.at - interval '10 minutes', expires_at = d.at
         FROM (SELECT clock_timestamp() + $2 * interval '1 millisecond' AS at) d
        WHERE h.id = $1::uuid RETURNING h.expires_at)
     UPDATE outbox SET available_at = (SELECT expires_at FROM moved) + $3 * interval '1 millisecond'
      WHERE work_key = 'hold.expire:' || $1::text`,
    [holdId, ms, workDelayMs],
  );
}

/** Locks the event row, as every state change does, until the returned function is called. */
export async function lockEvent(eventId: string): Promise<() => Promise<void>> {
  return holdLock('SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE', [eventId]);
}

export async function holdLock(sql: string, values: unknown[]): Promise<() => Promise<void>> {
  const client = await db.connect();
  await client.query('BEGIN');
  await client.query(sql, values);
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await client.query('COMMIT');
    client.release();
  };
}

export async function waitFor<T>(what: string, probe: () => Promise<T | undefined | null | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(25);
  }
}

/** Waits until no background work is due for the event. */
export const waitUntilQuiet = (eventId: string, timeoutMs = 30_000) =>
  waitFor(
    'background work to finish',
    async () =>
      (await rows(`SELECT 1 FROM outbox WHERE event_id = $1 AND completed_at IS NULL AND available_at <= clock_timestamp() LIMIT 1`, [eventId]))
        .length === 0,
    timeoutMs,
  );
