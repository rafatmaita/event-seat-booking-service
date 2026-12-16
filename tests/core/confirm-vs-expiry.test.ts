import { randomUUID } from 'node:crypto';
import { confirmHold, placeHold } from '@booking/booking-core';
import { createDatabase, createInTransaction } from '@booking/database';
import { handleDelivery, handlers } from '@booking/worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent, expireIn, lockEvent, rows, sleep, waitFor } from '../support/db.js';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

// T2 (tests/integration) lets a confirm and the worker's expiry race in real time, where the worker rarely arrives
// while the confirm is still running. Here both are queued behind the event lock, in each order, so that they really
// contend, and one consistent result is checked. Live workers would complete the expiry row themselves.
const database = createDatabase({ url: env.databaseUrl, poolSize: 4, applicationName: `t2-queue-${randomUUID()}` });
const inTransaction = createInTransaction(database);
let eventId: string;
let seatNumber = 0;

beforeAll(async () => {
  await killWorkers();
  eventId = await createTestEvent();
});
afterAll(async () => {
  await dropTestEvent(eventId);
  await database.$disconnect();
  await startWorkers();
});

async function makeHold(): Promise<{ holdId: string; messageId: string; userId: string; seatId: string }> {
  const seatId = `B-1-${++seatNumber}`;
  const userId = `user-${seatId}`;
  const { holdId } = await inTransaction(async (tx) => {
    const locked = await tx.lockEvent(eventId);
    if (!locked) throw new Error('event missing');
    return placeHold(tx, locked, { userId, seatIds: [seatId], waitlistEntryId: null, correlationId: null });
  });
  const [row] = await rows<{ id: string }>('SELECT id::text FROM outbox WHERE work_key = $1', [
    `hold.expire:${holdId}`,
  ]);
  if (!row) throw new Error('no outbox row');
  return { holdId, messageId: row.id, userId, seatId };
}

const message = (messageId: string, holdId: string) =>
  Buffer.from(
    JSON.stringify({
      messageId,
      type: 'hold.expire',
      schemaVersion: 1,
      correlationId: null,
      eventId,
      payload: { holdId },
      createdAt: '2026-01-01T00:00:00.000000Z',
    }),
  );

const expire = (messageId: string, holdId: string) =>
  handleDelivery(inTransaction, handlers, message(messageId, holdId));
const confirm = (holdId: string, userId: string) =>
  inTransaction((tx) => confirmHold(tx, { holdId, userId, correlationId: randomUUID() }));

/** How many sessions wait for the event row lock right now. */
const waiting = async () =>
  (
    await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%FOR NO KEY UPDATE%'`,
    )
  )[0]!.n;

const state = async (holdId: string, seatId: string) =>
  (
    await rows(
      `SELECT h.status, s.state, (SELECT count(*)::int FROM bookings b WHERE b.hold_id = h.id) AS bookings
         FROM holds h JOIN seats s ON s.event_id = h.event_id AND s.seat_id = $2 WHERE h.id = $1::uuid`,
      [holdId, seatId],
    )
  )[0];

/** Runs `first` and `second` into the lock queue in that order, keeps the lock until `holdMs` after the start, then lets go. */
async function queue<A, B>(first: () => Promise<A>, second: () => Promise<B>, release: () => Promise<void>) {
  const before = await waiting();
  const a = first();
  await waitFor('the first request to wait for the event lock', async () => (await waiting()) >= before + 1);
  const b = second();
  await waitFor('the second request to wait for the event lock', async () => (await waiting()) >= before + 2);
  return { release, results: async () => [await a, await b] as [A, B] };
}

describe('confirm and expiry contending for the event lock', () => {
  it('confirm queued first, the deadline passes while it waits: the confirm is refused and the expiry releases the seat', async () => {
    const hold = await makeHold();
    await expireIn(hold.holdId, 700);
    const unlock = await lockEvent(eventId);
    try {
      const queued = await queue(
        () => confirm(hold.holdId, hold.userId),
        () => expire(hold.messageId, hold.holdId),
        unlock,
      );
      await sleep(800); // past the deadline, still behind the lock
      await unlock();
      const [confirmed, expired] = await queued.results();
      expect(confirmed).toMatchObject({ ok: false, code: 'HOLD_EXPIRED' });
      expect(expired).toBe('ack');
    } finally {
      await unlock();
    }
    expect(await state(hold.holdId, hold.seatId)).toEqual({ status: 'expired', state: 'free', bookings: 0 });
  });

  it('expiry queued first, the deadline passes while it waits: the seat is released and the confirm is refused', async () => {
    const hold = await makeHold();
    await expireIn(hold.holdId, 700);
    const unlock = await lockEvent(eventId);
    try {
      const queued = await queue(
        () => expire(hold.messageId, hold.holdId),
        () => confirm(hold.holdId, hold.userId),
        unlock,
      );
      await sleep(800);
      await unlock();
      const [expired, confirmed] = await queued.results();
      expect(expired).toBe('ack');
      expect(confirmed).toMatchObject({ ok: false, code: 'HOLD_EXPIRED' });
    } finally {
      await unlock();
    }
    expect(await state(hold.holdId, hold.seatId)).toEqual({ status: 'expired', state: 'free', bookings: 0 });
  });

  it('confirm queued first, the deadline has not passed when the lock is released: the booking stands and the expiry changes nothing', async () => {
    const hold = await makeHold();
    await expireIn(hold.holdId, 5_000);
    const unlock = await lockEvent(eventId);
    try {
      const queued = await queue(
        () => confirm(hold.holdId, hold.userId),
        () => expire(hold.messageId, hold.holdId),
        unlock,
      );
      await unlock();
      const [confirmed, expired] = await queued.results();
      expect(confirmed).toMatchObject({ ok: true });
      expect(expired).toBe('ack'); // the confirm completed the expiry row, so there is nothing left to do
    } finally {
      await unlock();
    }
    expect(await state(hold.holdId, hold.seatId)).toEqual({ status: 'confirmed', state: 'booked', bookings: 1 });
  });

  it('an expiry message for a hold that was confirmed in the meantime releases nothing, even with its row open and the hold overdue', async () => {
    // The status guard of expireHold: a second defence behind completed_at. Reached only if the row was reopened.
    const hold = await makeHold();
    expect(await confirm(hold.holdId, hold.userId)).toMatchObject({ ok: true });
    await rows(`UPDATE outbox SET completed_at = NULL, published_at = NULL, claimed_until = NULL WHERE id = $1::uuid`, [
      hold.messageId,
    ]);
    await rows(
      `UPDATE holds SET created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes'
        WHERE id = $1::uuid`,
      [hold.holdId],
    );

    expect(await expire(hold.messageId, hold.holdId)).toBe('ack');

    expect(await state(hold.holdId, hold.seatId)).toEqual({ status: 'confirmed', state: 'booked', bookings: 1 });
    // Done, not rescheduled: without the guard a confirmed hold is "not overdue" and its row would be moved and left open.
    const [row] = await rows(`SELECT completed_at IS NOT NULL AS completed FROM outbox WHERE id = $1::uuid`, [
      hold.messageId,
    ]);
    expect(row).toEqual({ completed: true });
  });
});
