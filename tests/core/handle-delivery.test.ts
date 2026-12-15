import { randomUUID } from 'node:crypto';
import { placeHold } from '@booking/booking-core';
import { createDatabase, createInTransaction } from '@booking/database';
import { handleDelivery, handlers } from '@booking/worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent, rows } from '../support/db.js';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

const database = createDatabase({
  url: env.databaseUrl,
  poolSize: 4,
  applicationName: `delivery-test-${randomUUID()}`,
});
const inTransaction = createInTransaction(database);
let eventId: string;

// Live workers would consume and complete these rows themselves, so they stay stopped for this file.
beforeAll(async () => {
  await killWorkers();
  eventId = await createTestEvent();
});
afterAll(async () => {
  await dropTestEvent(eventId);
  await database.$disconnect();
  await startWorkers();
});

async function makeHold(seatId: string): Promise<{ holdId: string; messageId: string }> {
  const { holdId } = await inTransaction(async (tx) => {
    const locked = await tx.lockEvent(eventId);
    if (!locked) throw new Error('event missing');
    return placeHold(tx, locked, {
      userId: `user-${seatId}`,
      seatIds: [seatId],
      waitlistEntryId: null,
      correlationId: null,
    });
  });
  const [row] = await rows<{ id: string }>('SELECT id::text FROM outbox WHERE work_key = $1', [
    `hold.expire:${holdId}`,
  ]);
  if (!row) throw new Error('no outbox row');
  return { holdId, messageId: row.id };
}

const makeOverdue = (holdId: string) =>
  rows(
    `UPDATE holds SET created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes'
      WHERE id = $1::uuid`,
    [holdId],
  );

const message = (messageId: string, holdId: string, event = eventId) =>
  Buffer.from(
    JSON.stringify({
      messageId,
      type: 'hold.expire',
      schemaVersion: 1,
      correlationId: null,
      eventId: event,
      payload: { holdId },
      createdAt: '2026-01-01T00:00:00.000000Z',
    }),
  );

const handle = (content: Buffer) => handleDelivery(inTransaction, handlers, content);

describe('handleDelivery', () => {
  it('an early message is rescheduled, not completed', async () => {
    const { holdId, messageId } = await makeHold('A-1-1');
    // available_at starts equal to expires_at, so move it first: only a real reschedule can bring it back.
    await rows(
      `UPDATE outbox SET available_at = available_at - interval '1 hour',
              published_at = clock_timestamp(), claimed_until = clock_timestamp() WHERE id = $1::uuid`,
      [messageId],
    );
    expect(
      (
        await rows(
          `SELECT o.available_at = h.expires_at AS at_expiry FROM outbox o JOIN holds h ON h.id = $2::uuid WHERE o.id = $1::uuid`,
          [messageId, holdId],
        )
      )[0],
    ).toEqual({ at_expiry: false });

    expect(await handle(message(messageId, holdId))).toBe('ack');

    expect((await rows('SELECT status FROM holds WHERE id = $1::uuid', [holdId]))[0]).toEqual({ status: 'active' });
    expect(
      (
        await rows(
          `SELECT o.available_at = h.expires_at AS at_expiry, o.published_at IS NULL AS unpublished,
                  o.claimed_until IS NULL AS unclaimed, o.completed_at IS NULL AS open
             FROM outbox o JOIN holds h ON h.id = $2::uuid WHERE o.id = $1::uuid`,
          [messageId, holdId],
        )
      )[0],
    ).toEqual({ at_expiry: true, unpublished: true, unclaimed: true, open: true });
  });

  it('the same expiry handled twice in parallel takes effect once', async () => {
    const { holdId, messageId } = await makeHold('A-1-2');
    await makeOverdue(holdId);

    const results = await Promise.all([handle(message(messageId, holdId)), handle(message(messageId, holdId))]);

    expect(results).toEqual(['ack', 'ack']);
    expect(
      (
        await rows(
          `SELECT h.status, s.state, (SELECT count(*)::int FROM outbox o WHERE o.id = $2::uuid AND o.completed_at IS NOT NULL) AS completed
             FROM holds h JOIN seats s ON s.event_id = h.event_id AND s.seat_id = 'A-1-2' WHERE h.id = $1::uuid`,
          [holdId, messageId],
        )
      )[0],
    ).toEqual({ status: 'expired', state: 'free', completed: 1 });
  });

  it('a message whose outbox row is gone is acknowledged', async () => {
    const { holdId } = await makeHold('A-1-3');
    await makeOverdue(holdId);
    const unknown = randomUUID();

    expect(await handle(message(unknown, holdId))).toBe('ack');
    expect(await handle(message(unknown, holdId, `test-${randomUUID()}`))).toBe('ack');

    expect(
      (
        await rows(`SELECT h.status, s.state FROM holds h JOIN seats s ON s.hold_id = h.id WHERE h.id = $1::uuid`, [
          holdId,
        ])
      )[0],
    ).toEqual({ status: 'active', state: 'held' });
  });

  it('an unreadable message goes to the DLQ', async () => {
    expect(await handle(Buffer.from('not json'))).toBe('dead-letter');
    expect(await handle(Buffer.from(JSON.stringify({ type: 'something.else', schemaVersion: 1 })))).toBe('dead-letter');
  });
});
