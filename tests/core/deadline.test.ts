import { randomUUID } from 'node:crypto';
import { confirmLockedHold, placeHold } from '@booking/booking-core';
import type { DbTime, LockedEvent, Tx } from '@booking/booking-core';
import { createDatabase, createTx } from '@booking/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent } from '../support/db.js';
import { env } from '../support/env.js';

const database = createDatabase({
  url: env.databaseUrl,
  poolSize: 3,
  applicationName: `deadline-test-${randomUUID()}`,
});
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent();
});
afterAll(async () => {
  await dropTestEvent(eventId);
  await database.$disconnect();
});

type Query = <T>(sql: string, ...values: unknown[]) => Promise<T[]>;
class Rollback extends Error {}

/** Runs `work` in a transaction on one connection, then rolls it back, so no worker can see anything. */
async function inRolledBackTransaction(work: (tx: Tx, query: Query) => Promise<void>): Promise<void> {
  try {
    await database.$transaction(async (client) => {
      const query: Query = (sql, ...values) => client.$queryRawUnsafe(sql, ...values);
      await work(createTx(client), query);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

async function holdAndConfirmAt(offsetMicroseconds: number) {
  let outcome: Awaited<ReturnType<typeof confirmLockedHold>> | undefined;
  await inRolledBackTransaction(async (tx, query) => {
    const real = await tx.lockEvent(eventId);
    if (!real) throw new Error('event missing');
    const { holdId } = await placeHold(tx, real, {
      userId: 'owner',
      seatIds: ['A-1-1'],
      waitlistEntryId: null,
      correlationId: null,
    });
    // PostgreSQL computes the chosen time from expires_at, so no JavaScript Date rounds the microseconds.
    const [at] = await query<{ now: DbTime }>(
      `SELECT (expires_at + $2 * interval '1 microsecond')::text AS now FROM holds WHERE id = $1::uuid`,
      holdId,
      offsetMicroseconds,
    );
    const locked: LockedEvent = { eventId, now: at!.now };
    outcome = await confirmLockedHold(tx, locked, { holdId, userId: 'owner', correlationId: 'c1' });
  });
  return outcome;
}

describe('confirmLockedHold at the deadline', () => {
  it('one microsecond before the deadline succeeds', async () => {
    expect(await holdAndConfirmAt(-1)).toMatchObject({ ok: true, value: { seatIds: ['A-1-1'] } });
  });

  it('exactly at the deadline is HOLD_EXPIRED', async () => {
    expect(await holdAndConfirmAt(0)).toMatchObject({ ok: false, code: 'HOLD_EXPIRED' });
  });

  it('one microsecond after is HOLD_EXPIRED', async () => {
    expect(await holdAndConfirmAt(1)).toMatchObject({ ok: false, code: 'HOLD_EXPIRED' });
  });

  it('confirming reconsiders the owner where they still wait', async () => {
    await inRolledBackTransaction(async (tx, query) => {
      const locked = await tx.lockEvent(eventId);
      if (!locked) throw new Error('event missing');
      const { holdId } = await placeHold(tx, locked, {
        userId: 'owner',
        seatIds: ['A-1-1'],
        waitlistEntryId: null,
        correlationId: null,
      });
      await query(
        `INSERT INTO waitlist_entries (event_id, user_id, section, seat_count, joined_at)
         VALUES ($1, 'owner', 'C', 1, clock_timestamp())`,
        eventId,
      );

      const result = await confirmLockedHold(tx, locked, { holdId, userId: 'owner', correlationId: 'c1' });

      expect(result.ok).toBe(true);
      expect(
        await query(`SELECT work_key FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate'`, eventId),
      ).toEqual([{ work_key: `waitlist.allocate:${holdId}:C` }]);
      expect(
        await query(`SELECT completed_at IS NOT NULL AS done FROM outbox WHERE work_key = $1`, `hold.expire:${holdId}`),
      ).toEqual([{ done: true }]);
      expect(await query(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'A-1-1'`, eventId)).toEqual([
        { state: 'booked' },
      ]);
    });
  });
});
