import type { Database } from './client.js';

/** Safe to repeat: existing rows are left alone, so a restart never resets a seat. */
export async function seedSummerConcert(db: Database): Promise<void> {
  await db.$transaction([
    // PostgreSQL computes the start time: 20:00 in Amman is 17:00 UTC.
    db.$executeRaw`
      INSERT INTO events (id, name, starts_at, timezone)
      VALUES ('summer-concert-2027', 'Summer Concert',
              timestamp '2027-06-20 20:00' AT TIME ZONE 'Asia/Amman', 'Asia/Amman')
      ON CONFLICT DO NOTHING`,
    db.$executeRaw`
      INSERT INTO seats (event_id, seat_id, section, row_no, seat_no)
      SELECT 'summer-concert-2027', s || '-' || r || '-' || n, s, r, n
        FROM unnest(ARRAY['A','B','C','D','E']) s, generate_series(1, 10) r, generate_series(1, 10) n
      ON CONFLICT DO NOTHING`,
  ]);
}
