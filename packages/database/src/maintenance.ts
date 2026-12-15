import type { Database } from './client.js';
import { TRANSACTION_OPTIONS } from './transaction.js';

/**
 * Work that was published but never completed is sent again (SPEC section 5, point 4). The wait doubles with each
 * re-send up to 8 minutes, plus up to 20% jitter so the workers do not all act in the same second. Nothing gives up:
 * work that keeps failing is re-sent for as long as it takes, because dropping it would lose a hold or an offer.
 * Rows are locked with SKIP LOCKED, so this never waits for a consumer that is completing the same row.
 */
export async function resendStuckWork(db: Database): Promise<number> {
  return db.$executeRawUnsafe(
    `WITH stuck AS (
       SELECT id FROM outbox
        WHERE completed_at IS NULL AND published_at IS NOT NULL
          AND published_at < clock_timestamp()
              - interval '60 seconds' * power(2, least(resend_count, 3)) * (1 + random() * 0.2)
          FOR UPDATE SKIP LOCKED)
     UPDATE outbox o
        SET published_at = NULL, claimed_until = NULL, available_at = clock_timestamp(), resend_count = resend_count + 1
       FROM stuck WHERE o.id = stuck.id`,
  );
}

/**
 * Safety net for lost work (SPEC section 5, point 5). Each event is repaired under its own lock, in its own
 * transaction, so no transaction ever holds two event locks. The first query only finds suspects; the repair
 * checks again under the lock. Every repair is reported, because it should never happen. An event that fails does
 * not stop the others: `onFailure` hears of it, or, without one, the first failure is thrown after all were tried.
 */
export async function repairMissingWork(
  db: Database,
  onRepair?: (what: string, eventId: string) => void,
  onFailure?: (error: unknown, eventId: string) => void,
): Promise<number> {
  const suspects = await db.$queryRawUnsafe<{ event_id: string }[]>(
    `SELECT event_id FROM (
       SELECT h.event_id FROM holds h
        WHERE h.status = 'active' AND h.expires_at <= clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.work_key = 'hold.expire:' || h.id AND o.completed_at IS NULL)
       UNION
       SELECT s.event_id FROM seats s
        WHERE s.state = 'handoff'
          AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.event_id = s.event_id AND o.type = 'waitlist.allocate'
                            AND o.payload ->> 'section' = s.section AND o.completed_at IS NULL)
     ) suspect`,
  );
  let repaired = 0;
  const failures: unknown[] = [];
  for (const { event_id: eventId } of suspects) {
    try {
      repaired += await repairEvent(db, eventId, onRepair);
    } catch (error) {
      if (onFailure) onFailure(error, eventId);
      else failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  return repaired;
}

async function repairEvent(
  db: Database,
  eventId: string,
  onRepair?: (what: string, eventId: string) => void,
): Promise<number> {
  const done: string[] = [];
  await db.$transaction(async (client) => {
    const locked = await client.$queryRawUnsafe<unknown[]>(
      'SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE',
      eventId,
    );
    if (locked.length === 0) return;
    // The clock is read after the lock, in its own statement (SPEC section 4.1).
    const [clock] = await client.$queryRawUnsafe<{ now: string }[]>('SELECT clock_timestamp()::text AS now');
    const now = clock?.now;
    if (!now) throw new Error('the database returned no clock reading');

    // Reopen a finished or published row, or insert one. The hold is still active, so its work cannot be done.
    const holds = await client.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO outbox (work_key, type, event_id, payload, created_at, available_at)
         SELECT 'hold.expire:' || h.id, 'hold.expire', h.event_id, jsonb_build_object('holdId', h.id::text),
                $2::timestamptz, $2::timestamptz
           FROM holds h
          WHERE h.event_id = $1::text AND h.status = 'active' AND h.expires_at <= $2::timestamptz
            AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.work_key = 'hold.expire:' || h.id AND o.completed_at IS NULL)
         ON CONFLICT (work_key) DO UPDATE
           SET completed_at = NULL, published_at = NULL, claimed_until = NULL, available_at = $2::timestamptz
         RETURNING (payload ->> 'holdId') AS id`,
      eventId,
      now,
    );
    for (const hold of holds) done.push(`hold ${hold.id} had no pending expiry work`);

    const sections = await client.$queryRawUnsafe<{ section: string }[]>(
      `WITH missing AS (
           SELECT DISTINCT s.section FROM seats s
            WHERE s.event_id = $1::text AND s.state = 'handoff'
              AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.event_id = s.event_id AND o.type = 'waitlist.allocate'
                                AND o.payload ->> 'section' = s.section AND o.completed_at IS NULL))
         INSERT INTO outbox (work_key, type, event_id, payload, created_at, available_at)
         SELECT 'waitlist.allocate:repair-' || gen_random_uuid() || ':' || section, 'waitlist.allocate', $1::text,
                jsonb_build_object('section', section), $2::timestamptz, $2::timestamptz
           FROM missing
         RETURNING (payload ->> 'section') AS section`,
      eventId,
      now,
    );
    for (const { section } of sections)
      done.push(`section ${section} had handoff seats and no pending allocation work`);
  }, TRANSACTION_OPTIONS);
  // Reported after the commit, so a callback that throws cannot undo a repair.
  for (const what of done) onRepair?.(what, eventId);
  return done.length;
}

/** Hourly (SPEC section 5, point 6): expired idempotency records and outbox rows completed over 24 hours ago. */
export async function cleanUp(
  db: Database,
  batchSize: number,
): Promise<{ idempotencyRecords: number; outboxRows: number }> {
  const idempotencyRecords = await deleteInBatches(
    db,
    `DELETE FROM idempotency_records WHERE (user_id, key) IN (
       SELECT user_id, key FROM idempotency_records WHERE expires_at < clock_timestamp()
        LIMIT $1::int FOR UPDATE SKIP LOCKED)`,
    batchSize,
  );
  const outboxRows = await deleteInBatches(
    db,
    `DELETE FROM outbox WHERE id IN (
       SELECT id FROM outbox WHERE completed_at < clock_timestamp() - interval '24 hours'
        LIMIT $1::int FOR UPDATE SKIP LOCKED)`,
    batchSize,
  );
  return { idempotencyRecords, outboxRows };
}

async function deleteInBatches(db: Database, sql: string, batchSize: number): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await db.$executeRawUnsafe(sql, batchSize);
    total += deleted;
    if (deleted < batchSize) return total;
  }
}
