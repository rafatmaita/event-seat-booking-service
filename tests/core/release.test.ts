import { randomUUID } from 'node:crypto';
import { createHold, placeHold, releaseHold } from '@booking/booking-core';
import type { Tx } from '@booking/booking-core';
import { createDatabase, createTx } from '@booking/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent } from '../support/db.js';
import { env } from '../support/env.js';

const database = createDatabase({ url: env.databaseUrl, poolSize: 3, applicationName: `release-test-${randomUUID()}` });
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

/**
 * Runs `work` in a transaction on the one connection, then rolls it back. Nothing is committed, so a live worker
 * can never process the `handoff` seats before the assertions have run.
 */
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

const waitFor = (query: Query, userId: string, section: string) =>
  query(
    `INSERT INTO waitlist_entries (event_id, user_id, section, seat_count, joined_at)
     VALUES ($1, $2, $3, 1, clock_timestamp())`,
    eventId,
    userId,
    section,
  );

const lock = async (tx: Tx) => {
  const locked = await tx.lockEvent(eventId);
  if (!locked) throw new Error('event missing');
  return locked;
};

describe('releaseHold', () => {
  it('seats go to handoff only in sections where someone waits', async () => {
    await inRolledBackTransaction(async (tx, query) => {
      const locked = await lock(tx);
      const owner = { userId: 'owner', seatIds: ['A-1-1', 'B-1-1'], waitlistEntryId: null, correlationId: null };
      const { holdId } = await placeHold(tx, locked, owner);
      await waitFor(query, 'someone-else', 'A');

      await releaseHold(tx, locked, { holdId, userId: 'owner' }, 'cancelled', null);

      expect(
        await query(
          `SELECT seat_id, state, hold_id FROM seats WHERE event_id = $1 AND seat_id IN ('A-1-1', 'B-1-1') ORDER BY seat_id`,
          eventId,
        ),
      ).toEqual([
        { seat_id: 'A-1-1', state: 'handoff', hold_id: null },
        { seat_id: 'B-1-1', state: 'free', hold_id: null },
      ]);
      expect(
        await query(`SELECT status, ended_at IS NOT NULL AS ended FROM holds WHERE id = $1::uuid`, holdId),
      ).toEqual([{ status: 'cancelled', ended: true }]);
      expect(
        await query(`SELECT completed_at IS NOT NULL AS done FROM outbox WHERE work_key = $1`, `hold.expire:${holdId}`),
      ).toEqual([{ done: true }]);
      expect(
        await query(`SELECT work_key FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate'`, eventId),
      ).toEqual([{ work_key: `waitlist.allocate:${holdId}:A` }]);
    });
  });

  it("the ended hold's owner is reconsidered where they still wait", async () => {
    await inRolledBackTransaction(async (tx, query) => {
      const locked = await lock(tx);
      const { holdId } = await placeHold(tx, locked, {
        userId: 'owner',
        seatIds: ['A-1-1'],
        waitlistEntryId: null,
        correlationId: null,
      });
      await waitFor(query, 'owner', 'C');

      await releaseHold(tx, locked, { holdId, userId: 'owner' }, 'expired', null);

      expect(await query(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'A-1-1'`, eventId)).toEqual([
        { state: 'free' },
      ]);
      expect(
        await query(`SELECT work_key FROM outbox WHERE event_id = $1 AND type = 'waitlist.allocate'`, eventId),
      ).toEqual([{ work_key: `waitlist.allocate:${holdId}:C` }]);
    });
  });
});

describe('createHold', () => {
  it('releases the overdue hold of the same user and then holds the new seats', async () => {
    await inRolledBackTransaction(async (tx, query) => {
      const locked = await lock(tx);
      const { holdId } = await placeHold(tx, locked, {
        userId: 'late',
        seatIds: ['D-1-1'],
        waitlistEntryId: null,
        correlationId: null,
      });
      await query(
        `UPDATE holds SET created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes' WHERE id = $1::uuid`,
        holdId,
      );

      const result = await createHold(tx, { eventId, userId: 'late', seatIds: ['D-1-2'], correlationId: 'r1' });

      expect(result.ok).toBe(true);
      expect(await query(`SELECT status FROM holds WHERE id = $1::uuid`, holdId)).toEqual([{ status: 'expired' }]);
      expect(await query(`SELECT seat_id FROM seats WHERE event_id = $1 AND state = 'held'`, eventId)).toEqual([
        { seat_id: 'D-1-2' },
      ]);
    });
  });
});
