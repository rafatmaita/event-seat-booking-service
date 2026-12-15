import { randomUUID } from 'node:crypto';
import type { ClaimedWork, WorkEnvelope } from '@booking/contracts';
import { createDatabase, createOutbox } from '@booking/database';
import { PublishReturnedError, relayOnce } from '@booking/messaging';
import type { Publisher } from '@booking/messaging';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent, rows } from '../support/db.js';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

const database = createDatabase({ url: env.databaseUrl, poolSize: 4, applicationName: `relay-test-${randomUUID()}` });
const outbox = createOutbox(database);
let eventId: string;

// Live workers would publish and mark these rows themselves, so they stay stopped for this file.
beforeAll(async () => {
  await killWorkers();
  eventId = await createTestEvent();
});
afterAll(async () => {
  await dropTestEvent(eventId);
  await database.$disconnect();
  await startWorkers();
});

/** Inserts `count` allocation rows that are due (or due in `availableInMs`), with a unique key each. */
async function insertWork(count: number, availableInMs = -1000): Promise<void> {
  await rows(
    `INSERT INTO outbox (work_key, type, event_id, payload, created_at, available_at)
     SELECT 'waitlist.allocate:' || gen_random_uuid() || ':A', 'waitlist.allocate', $1, '{"section":"A"}'::jsonb,
            clock_timestamp(), clock_timestamp() + $2 * interval '1 millisecond'
       FROM generate_series(1, $3)`,
    [eventId, availableInMs, count],
  );
}

const mine = (ids: string[]) =>
  rows<{ id: string }>('SELECT id::text FROM outbox WHERE event_id = $1 AND id::text = ANY($2)', [eventId, ids]);
const state = async (id: string) =>
  (
    await rows<{ published_at: Date | null; claimed_until: Date | null }>(
      'SELECT published_at, claimed_until FROM outbox WHERE id = $1::uuid',
      [id],
    )
  )[0];
const cleanSlate = () => rows('DELETE FROM outbox WHERE event_id = $1', [eventId]);
const returned: Publisher = { publish: async () => 'returned' };
const lostBroker: Publisher = { publish: () => Promise.reject(new Error('broker lost')) };
const confirmed: Publisher = { publish: async () => 'confirmed' };

describe('claimDue', () => {
  it('two relays never claim the same row', async () => {
    await cleanSlate();
    await insertWork(60);
    const [first, second] = await Promise.all([outbox.claimDue(50), outbox.claimDue(50)]);
    // Rows of other events may be due too, so look at every id that came back, not only this event's.
    const ids = [...first, ...second].map((work) => work.envelope.messageId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(60);
  });

  it('work for the future is not claimed', async () => {
    await cleanSlate();
    await insertWork(3, 60_000);
    const claimed = await outbox.claimDue(50);
    expect((await mine(claimed.map((work) => work.envelope.messageId))).length).toBe(0);
  });

  it('returns a valid envelope and the lease as text with microseconds', async () => {
    await cleanSlate();
    await insertWork(1);
    const [work] = (await outbox.claimDue(50)).filter((w) => w.envelope.eventId === eventId);
    expect(work?.envelope).toMatchObject({
      type: 'waitlist.allocate',
      schemaVersion: 1,
      eventId,
      correlationId: null,
      payload: { section: 'A' },
    });
    expect(work?.envelope.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
    expect(typeof work?.claim).toBe('string');
  });
});

describe('markPublished', () => {
  it('a confirmed message is marked once, and not after the claim changed', async () => {
    await cleanSlate();
    await insertWork(2);
    const claimed = (await outbox.claimDue(50)).filter((w) => w.envelope.eventId === eventId);
    const [kept, stolen] = claimed as [ClaimedWork, ClaimedWork];
    expect(await outbox.markPublished(kept)).toBe(true);
    expect(await outbox.markPublished(kept)).toBe(false);
    expect((await state(kept.envelope.messageId))?.published_at).not.toBeNull();

    await rows(`UPDATE outbox SET claimed_until = claimed_until + interval '1 microsecond' WHERE id = $1::uuid`, [
      stolen.envelope.messageId,
    ]);
    expect(await outbox.markPublished(stolen)).toBe(false);
    expect((await state(stolen.envelope.messageId))?.published_at).toBeNull();
  });

  it('does not mark completed work', async () => {
    await cleanSlate();
    await insertWork(1);
    const [work] = (await outbox.claimDue(50)).filter((w) => w.envelope.eventId === eventId) as [ClaimedWork];
    await rows(`UPDATE outbox SET completed_at = clock_timestamp() WHERE id = $1::uuid`, [work.envelope.messageId]);
    expect(await outbox.markPublished(work)).toBe(false);
  });
});

describe('relayOnce', () => {
  const sentFor = (sent: WorkEnvelope[]) => sent.filter((envelope) => envelope.eventId === eventId);

  it('publishes due work and marks it published', async () => {
    await cleanSlate();
    await insertWork(5);
    const sent: WorkEnvelope[] = [];
    const count = await relayOnce(outbox, {
      publish: async (envelope) => {
        sent.push(envelope);
        return 'confirmed';
      },
    });
    expect(count).toBeGreaterThanOrEqual(5);
    expect(sentFor(sent)).toHaveLength(5);
    expect(await rows('SELECT 1 FROM outbox WHERE event_id = $1 AND published_at IS NULL', [eventId])).toEqual([]);
  });

  it.each([
    ['a returned publish', returned],
    ['a failed publish', lostBroker],
  ])('%s stays due: not published, and claimable again once the lease has passed', async (_name, publisher) => {
    await cleanSlate();
    await insertWork(2);
    await relayOnce(outbox, publisher);
    expect(await rows('SELECT 1 FROM outbox WHERE event_id = $1 AND published_at IS NOT NULL', [eventId])).toEqual([]);
    // Still leased: another relay must not take it yet.
    expect((await outbox.claimDue(50)).filter((w) => w.envelope.eventId === eventId)).toHaveLength(0);
    await rows(`UPDATE outbox SET claimed_until = clock_timestamp() - interval '1 second' WHERE event_id = $1`, [
      eventId,
    ]);
    expect(await relayOnce(outbox, confirmed)).toBeGreaterThanOrEqual(2);
    expect(await rows('SELECT 1 FROM outbox WHERE event_id = $1 AND published_at IS NULL', [eventId])).toEqual([]);
  });
});

describe('relayOnce failure reports', () => {
  it('reports a returned publish with its message id and type', async () => {
    await cleanSlate();
    await insertWork(2);
    const reported: unknown[] = [];
    await relayOnce(outbox, returned, (error) => reported.push(error));
    const mineReported = reported.filter(
      (error): error is PublishReturnedError => error instanceof PublishReturnedError,
    );
    expect(mineReported.length).toBeGreaterThanOrEqual(2);
    expect(mineReported[0]).toMatchObject({ type: 'waitlist.allocate' });
    expect(mineReported[0]?.messageId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('recordFailure', () => {
  it('writes last_error', async () => {
    await cleanSlate();
    await insertWork(1);
    const [work] = (await outbox.claimDue(50)).filter((w) => w.envelope.eventId === eventId) as [ClaimedWork];
    await outbox.recordFailure(work.envelope.messageId, 'TimeoutError');
    expect(await rows('SELECT last_error FROM outbox WHERE id = $1::uuid', [work.envelope.messageId])).toEqual([
      { last_error: 'TimeoutError' },
    ]);
  });
});
