import type { DbTime, LockedEvent, Tx } from '@booking/booking-core';
import type { Prisma } from './generated/client.js';

type Client = Prisma.TransactionClient;

/**
 * The SQL behind `Tx`. Every statement runs on the one connection of the transaction, and none uses the
 * transaction-start clock: the time is read once, in its own statement, after the event lock (SPEC section 4.1).
 */
export function createTx(client: Client): Tx {
  const readClock = async (): Promise<DbTime> => {
    const [row] = await client.$queryRawUnsafe<{ now: DbTime }[]>('SELECT clock_timestamp()::text AS now');
    if (!row) throw new Error('the database returned no clock reading');
    return row.now;
  };

  return {
    async lockIdempotencyKey(userId, key) {
      await client.$executeRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtextextended($1::text || chr(31) || $2::text, 0))',
        userId,
        key,
      );
    },

    async lockEvent(eventId) {
      // T2 looks for exactly this text in pg_stat_activity: do not reformat it.
      const found = await client.$queryRawUnsafe<unknown[]>(
        'SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE',
        eventId,
      );
      if (found.length === 0) return null;
      return { eventId, now: await readClock() };
    },

    readClock,

    async enqueueHoldExpiry(locked, { holdId, correlationId }) {
      const workKey = `hold.expire:${holdId}`;
      const inserted = await client.$executeRawUnsafe(
        `INSERT INTO outbox (work_key, type, event_id, payload, correlation_id, created_at, available_at)
         SELECT $1::text, 'hold.expire', $2::text, jsonb_build_object('holdId', h.id::text), $3::text,
                $4::timestamptz, h.expires_at
           FROM holds h WHERE h.id = $5::uuid AND h.event_id = $2::text
         ON CONFLICT (work_key) DO NOTHING`,
        workKey,
        locked.eventId,
        correlationId,
        locked.now,
        holdId,
      );
      if (inserted === 0) await expectWorkExists(client, workKey);
    },

    async enqueueAllocation(locked, { cause, section, correlationId }) {
      await client.$executeRawUnsafe(
        `INSERT INTO outbox (work_key, type, event_id, payload, correlation_id, created_at, available_at)
         VALUES ($1::text, 'waitlist.allocate', $2::text, jsonb_build_object('section', $3::text), $4::text,
                 $5::timestamptz, $5::timestamptz)
         ON CONFLICT (work_key) DO NOTHING`,
        `waitlist.allocate:${cause}:${section}`,
        locked.eventId,
        section,
        correlationId,
        locked.now,
      );
    },

    async completeWork(locked: LockedEvent, workKey) {
      await client.$executeRawUnsafe(
        `UPDATE outbox SET completed_at = $1::timestamptz
          WHERE work_key = $2::text AND event_id = $3::text AND completed_at IS NULL`,
        locked.now,
        workKey,
        locked.eventId,
      );
    },
  };
}

/** Inserting nothing is fine when the work was already there, but not when the hold it belongs to is missing. */
async function expectWorkExists(client: Client, workKey: string): Promise<void> {
  const found = await client.$queryRawUnsafe<unknown[]>('SELECT 1 FROM outbox WHERE work_key = $1::text', workKey);
  if (found.length === 0) throw new Error('cannot enqueue hold expiry: the hold does not exist in this event');
}
