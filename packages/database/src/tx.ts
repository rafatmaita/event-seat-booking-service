import type { DbTime, HoldStatus, HoldView, LockedEvent, Tx, WaitlistView } from '@booking/booking-core';
import { compareSeatIds } from '@booking/contracts';
import type { Section } from '@booking/contracts';
import type { Prisma } from './generated/client.js';
import { findStoredResponse } from './queries/stored-response.js';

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

    findStoredResponse: (request) => findStoredResponse(client, request),

    async storeResponse(request, response, now) {
      await client.$executeRawUnsafe(
        `INSERT INTO idempotency_records (user_id, key, fingerprint, response_status, response_body, created_at, expires_at)
         VALUES ($1::text, $2::text, $3::text, $4::int, $5::text, $6::timestamptz, $6::timestamptz + interval '24 hours')
         ON CONFLICT (user_id, key) DO UPDATE
           SET fingerprint = EXCLUDED.fingerprint, response_status = EXCLUDED.response_status,
               response_body = EXCLUDED.response_body, created_at = EXCLUDED.created_at,
               expires_at = EXCLUDED.expires_at`,
        request.userId,
        request.key,
        request.fingerprint,
        response.status,
        response.body,
        now,
      );
    },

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

    async lockWork(locked, messageId) {
      const [row] = await client.$queryRawUnsafe<{ completed: boolean }[]>(
        'SELECT completed_at IS NOT NULL AS completed FROM outbox WHERE id = $1::uuid AND event_id = $2::text FOR UPDATE',
        messageId,
        locked.eventId,
      );
      if (!row) return 'missing';
      return row.completed ? 'completed' : 'pending';
    },

    async completeWorkById(locked, messageId) {
      await client.$executeRawUnsafe(
        `UPDATE outbox SET completed_at = $1::timestamptz
          WHERE id = $2::uuid AND event_id = $3::text AND completed_at IS NULL`,
        locked.now,
        messageId,
        locked.eventId,
      );
    },

    async rescheduleExpiry(locked, holdId) {
      await client.$executeRawUnsafe(
        `UPDATE outbox o SET available_at = h.expires_at, published_at = NULL, claimed_until = NULL
           FROM holds h
          WHERE o.work_key = $1::text AND o.event_id = $2::text AND o.completed_at IS NULL
            AND h.id = $3::uuid AND h.event_id = $2::text`,
        `hold.expire:${holdId}`,
        locked.eventId,
        holdId,
      );
    },

    async findActiveHold(locked, userId) {
      const [row] = await client.$queryRawUnsafe<{ hold_id: string; overdue: boolean }[]>(
        `SELECT id::text AS hold_id, expires_at <= $3::timestamptz AS overdue
           FROM holds WHERE event_id = $1::text AND user_id = $2::text AND status = 'active'`,
        locked.eventId,
        userId,
        locked.now,
      );
      return row ? { holdId: row.hold_id, overdue: row.overdue } : null;
    },

    async findUnavailableSeats(locked, seatIds) {
      const rows = await client.$queryRawUnsafe<{ seat_id: string }[]>(
        `SELECT r.seat_id FROM unnest($2::text[]) AS r(seat_id)
           LEFT JOIN seats s ON s.event_id = $1::text AND s.seat_id = r.seat_id
          WHERE s.state IS DISTINCT FROM 'free'`,
        locked.eventId,
        seatIds,
      );
      return rows.map((row) => row.seat_id).sort(compareSeatIds);
    },

    async insertHold(locked, { userId, seatIds, waitlistEntryId }): Promise<HoldView> {
      // The order is fixed: the foreign keys need the hold first and the seats last, and T3 freezes a worker
      // between the first and the third statement.
      const [created] = await client.$queryRawUnsafe<{ id: string; expires_at: DbTime }[]>(
        `INSERT INTO holds (event_id, user_id, created_at, expires_at, waitlist_entry_id)
         VALUES ($1::text, $2::text, $3::timestamptz, $3::timestamptz + interval '10 minutes', $4::uuid)
         RETURNING id::text AS id,
                   to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at`,
        locked.eventId,
        userId,
        locked.now,
        waitlistEntryId,
      );
      if (!created) throw new Error('the hold was not inserted');
      await client.$executeRawUnsafe(
        `INSERT INTO hold_seats (hold_id, event_id, seat_id) SELECT $1::uuid, $2::text, unnest($3::text[])`,
        created.id,
        locked.eventId,
        seatIds,
      );
      const taken = await client.$executeRawUnsafe(
        `UPDATE seats SET state = 'held', hold_id = $1::uuid
          WHERE event_id = $2::text AND seat_id = ANY($3::text[]) AND state IN ('free', 'handoff')`,
        created.id,
        locked.eventId,
        seatIds,
      );
      if (taken !== seatIds.length) throw new Error('a seat was not available although the event lock is held');
      return { holdId: created.id, seatIds: [...seatIds].sort(compareSeatIds), expiresAt: created.expires_at };
    },

    async releaseSeats(locked, holdId) {
      const rows = await client.$queryRawUnsafe<{ section: Section; state: string }[]>(
        `UPDATE seats s
            SET hold_id = NULL,
                state = CASE WHEN EXISTS (SELECT 1 FROM waitlist_entries w
                                           WHERE w.event_id = s.event_id AND w.section = s.section
                                             AND w.status = 'waiting')
                             THEN 'handoff' ELSE 'free' END
          WHERE s.event_id = $1::text AND s.hold_id = $2::uuid
        RETURNING s.section, s.state`,
        locked.eventId,
        holdId,
      );
      return [...new Set(rows.filter((row) => row.state === 'handoff').map((row) => row.section))];
    },

    async endHold(locked, holdId, to) {
      const ended = await client.$executeRawUnsafe(
        `UPDATE holds SET status = $3::text, ended_at = $4::timestamptz
          WHERE id = $1::uuid AND event_id = $2::text AND status = 'active'`,
        holdId,
        locked.eventId,
        to,
        locked.now,
      );
      if (ended !== 1) throw new Error('cannot end the hold: it is not active in this event');
    },

    async findHoldEvent(holdId) {
      const [row] = await client.$queryRawUnsafe<{ event_id: string }[]>(
        'SELECT event_id FROM holds WHERE id = $1::uuid',
        holdId,
      );
      return row ? row.event_id : null;
    },

    async readHold(locked, holdId) {
      const [row] = await client.$queryRawUnsafe<
        { user_id: string; status: HoldStatus; overdue: boolean; seat_ids: string[] }[]
      >(
        `SELECT h.user_id, h.status, h.status = 'active' AND h.expires_at <= $3::timestamptz AS overdue,
                ARRAY(SELECT hs.seat_id FROM hold_seats hs WHERE hs.hold_id = h.id) AS seat_ids
           FROM holds h WHERE h.id = $1::uuid AND h.event_id = $2::text`,
        holdId,
        locked.eventId,
        locked.now,
      );
      if (!row) return null;
      return {
        holdId,
        userId: row.user_id,
        status: row.status,
        overdue: row.overdue,
        seatIds: [...row.seat_ids].sort(compareSeatIds),
      };
    },

    async bookHold(locked, holdId) {
      // The order is fixed by the foreign keys: the booking needs a confirmed hold, and the seats come last.
      await client.$executeRawUnsafe(
        `UPDATE holds SET status = 'confirmed', ended_at = $3::timestamptz
          WHERE id = $1::uuid AND event_id = $2::text AND status = 'active'`,
        holdId,
        locked.eventId,
        locked.now,
      );
      const [booking] = await client.$queryRawUnsafe<{ id: string }[]>(
        `INSERT INTO bookings (hold_id, event_id, user_id, confirmed_at)
         SELECT id, event_id, user_id, $3::timestamptz FROM holds WHERE id = $1::uuid AND event_id = $2::text
         RETURNING id::text AS id`,
        holdId,
        locked.eventId,
        locked.now,
      );
      if (!booking) throw new Error('the booking was not inserted');
      await client.$executeRawUnsafe(
        `INSERT INTO booking_seats (booking_id, event_id, seat_id)
         SELECT $1::uuid, event_id, seat_id FROM hold_seats WHERE hold_id = $2::uuid`,
        booking.id,
        holdId,
      );
      const seats = await client.$queryRawUnsafe<{ seat_id: string }[]>(
        `UPDATE seats SET state = 'booked', hold_id = NULL, booking_id = $1::uuid
          WHERE event_id = $2::text AND hold_id = $3::uuid RETURNING seat_id`,
        booking.id,
        locked.eventId,
        holdId,
      );
      return { bookingId: booking.id, seatIds: seats.map((s) => s.seat_id).sort(compareSeatIds) };
    },

    async findWaitingSections(locked, userId) {
      const rows = await client.$queryRawUnsafe<{ section: Section }[]>(
        `SELECT DISTINCT section FROM waitlist_entries
          WHERE event_id = $1::text AND user_id = $2::text AND status = 'waiting'`,
        locked.eventId,
        userId,
      );
      return rows.map((row) => row.section);
    },

    async insertEntry(locked, { userId, section, count }): Promise<WaitlistView | 'already-waiting'> {
      // The partial unique index decides a duplicate; the event lock makes the conflict and `seq` race-free.
      const [row] = await client.$queryRawUnsafe<{ id: string; seq: string }[]>(
        `INSERT INTO waitlist_entries (event_id, user_id, section, seat_count, joined_at)
         VALUES ($1::text, $2::text, $3::text, $4::int, $5::timestamptz)
         ON CONFLICT (event_id, user_id, section) WHERE status = 'waiting' DO NOTHING
         RETURNING id::text AS id, seq::text AS seq`,
        locked.eventId,
        userId,
        section,
        count,
        locked.now,
      );
      if (!row) return 'already-waiting';
      const [place] = await client.$queryRawUnsafe<{ position: number }[]>(
        `SELECT count(*)::int AS position FROM waitlist_entries
          WHERE event_id = $1::text AND section = $2::text AND status = 'waiting' AND seq <= $3::bigint`,
        locked.eventId,
        section,
        row.seq,
      );
      if (!place) throw new Error('the database returned no position');
      return { entryId: row.id, section, count, status: 'waiting', position: place.position };
    },

    async findEntry(entryId) {
      const [row] = await client.$queryRawUnsafe<{ event_id: string; user_id: string }[]>(
        'SELECT event_id, user_id FROM waitlist_entries WHERE id = $1::uuid',
        entryId,
      );
      return row ? { eventId: row.event_id, userId: row.user_id } : null;
    },

    async cancelWaitingEntry(locked, entryId) {
      await client.$executeRawUnsafe(
        `UPDATE waitlist_entries SET status = 'cancelled'
          WHERE id = $1::uuid AND event_id = $2::text AND status = 'waiting'`,
        entryId,
        locked.eventId,
      );
    },

    async findOverdueHoldsOfWaiting(locked, section) {
      const rows = await client.$queryRawUnsafe<{ hold_id: string; user_id: string }[]>(
        `SELECT h.id::text AS hold_id, h.user_id FROM holds h
          WHERE h.event_id = $1::text AND h.status = 'active' AND h.expires_at <= $3::timestamptz
            AND EXISTS (SELECT 1 FROM waitlist_entries w
                         WHERE w.event_id = h.event_id AND w.user_id = h.user_id
                           AND w.section = $2::text AND w.status = 'waiting')
          ORDER BY h.expires_at, h.id`,
        locked.eventId,
        section,
        locked.now,
      );
      return rows.map((row) => ({ holdId: row.hold_id, userId: row.user_id }));
    },

    async readEligibleEntries(locked, section) {
      const rows = await client.$queryRawUnsafe<{ id: string; seat_count: number; user_id: string }[]>(
        `SELECT w.id::text AS id, w.seat_count, w.user_id FROM waitlist_entries w
          WHERE w.event_id = $1::text AND w.section = $2::text AND w.status = 'waiting'
            AND NOT EXISTS (SELECT 1 FROM holds h
                             WHERE h.event_id = w.event_id AND h.user_id = w.user_id AND h.status = 'active')
          ORDER BY w.seq`,
        locked.eventId,
        section,
      );
      return rows.map((row) => ({ entryId: row.id, count: row.seat_count, userId: row.user_id }));
    },

    async readAvailableSeats(locked, section) {
      const rows = await client.$queryRawUnsafe<{ seat_id: string; row_no: number; seat_no: number }[]>(
        `SELECT seat_id, row_no, seat_no FROM seats
          WHERE event_id = $1::text AND section = $2::text AND state IN ('free', 'handoff')`,
        locked.eventId,
        section,
      );
      return rows.map((row) => ({ seatId: row.seat_id, row: row.row_no, number: row.seat_no }));
    },

    async markOffered(locked, entryId) {
      const marked = await client.$executeRawUnsafe(
        `UPDATE waitlist_entries SET status = 'offered'
          WHERE id = $1::uuid AND event_id = $2::text AND status = 'waiting'`,
        entryId,
        locked.eventId,
      );
      if (marked !== 1) throw new Error('cannot mark the entry offered: it is not waiting in this event');
    },

    async freeLeftoverSeats(locked, section) {
      await client.$executeRawUnsafe(
        `UPDATE seats SET state = 'free'
          WHERE event_id = $1::text AND section = $2::text AND state = 'handoff'`,
        locked.eventId,
        section,
      );
    },
  };
}

/** Inserting nothing is fine when the work was already there, but not when the hold it belongs to is missing. */
async function expectWorkExists(client: Client, workKey: string): Promise<void> {
  const found = await client.$queryRawUnsafe<unknown[]>('SELECT 1 FROM outbox WHERE work_key = $1::text', workKey);
  if (found.length === 0) throw new Error('cannot enqueue hold expiry: the hold does not exist in this event');
}
