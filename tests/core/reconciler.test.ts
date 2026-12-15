import { randomUUID } from 'node:crypto';
import { cleanUp, createDatabase, repairMissingWork, resendStuckWork } from '@booking/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent, rows } from '../support/db.js';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

const database = createDatabase({
  url: env.databaseUrl,
  poolSize: 3,
  applicationName: `reconciler-test-${randomUUID()}`,
});
let eventId: string;

// Live workers would re-send, repair and publish these rows themselves, so they stay stopped for this file.
beforeAll(async () => {
  await killWorkers();
  eventId = await createTestEvent();
});
afterAll(async () => {
  await dropTestEvent(eventId);
  await database.$disconnect();
  await startWorkers();
});

/** One allocation row that was published `publishedAgoSeconds` ago and never completed. */
async function insertPublished(publishedAgoSeconds: number, resendCount: number): Promise<string> {
  const [row] = await rows<{ id: string }>(
    `INSERT INTO outbox (work_key, type, event_id, payload, created_at, available_at, published_at, resend_count)
     VALUES ('waitlist.allocate:' || gen_random_uuid() || ':A', 'waitlist.allocate', $1, '{"section":"A"}'::jsonb,
             clock_timestamp() - interval '1 day', clock_timestamp() - interval '1 day',
             clock_timestamp() - $2 * interval '1 second', $3)
     RETURNING id::text`,
    [eventId, publishedAgoSeconds, resendCount],
  );
  if (!row) throw new Error('insert failed');
  return row.id;
}

const work = async (id: string) =>
  (
    await rows<{ published_at: Date | null; claimed_until: Date | null; resend_count: number; id: string }>(
      'SELECT id::text, published_at, claimed_until, resend_count FROM outbox WHERE id = $1::uuid',
      [id],
    )
  )[0];

describe('resendStuckWork', () => {
  it('work published long ago is sent again with the same id', async () => {
    const id = await insertPublished(80, 0);
    await resendStuckWork(database);
    const after = await work(id);
    expect(after).toMatchObject({ id, published_at: null, claimed_until: null, resend_count: 1 });
    const [due] = await rows<{ due: boolean }>(
      'SELECT available_at <= clock_timestamp() AS due FROM outbox WHERE id = $1::uuid',
      [id],
    );
    expect(due?.due).toBe(true);
  });

  it('each re-send waits longer', async () => {
    const recent = await insertPublished(80, 1);
    const old = await insertPublished(150, 1);
    await resendStuckWork(database);
    expect(await work(recent)).toMatchObject({ resend_count: 1 });
    expect((await work(recent))?.published_at).not.toBeNull();
    expect(await work(old)).toMatchObject({ resend_count: 2, published_at: null });
  });

  it('finished work is never sent again', async () => {
    const id = await insertPublished(10_000, 0);
    await rows('UPDATE outbox SET completed_at = clock_timestamp() WHERE id = $1::uuid', [id]);
    await resendStuckWork(database);
    expect(await work(id)).toMatchObject({ resend_count: 0 });
    expect((await work(id))?.published_at).not.toBeNull();
  });
});

describe('repairMissingWork', () => {
  it('repair recreates lost work', async () => {
    const [hold] = await rows<{ id: string }>(
      `INSERT INTO holds (event_id, user_id, created_at, expires_at)
       SELECT $1, 'repair-user', t - interval '11 minutes', t - interval '1 minute' FROM (SELECT clock_timestamp() t) c
       RETURNING id::text`,
      [eventId],
    );
    await rows(`UPDATE seats SET state = 'handoff' WHERE event_id = $1 AND seat_id = 'B-1-1'`, [eventId]);

    const repairs: string[] = [];
    expect(await repairMissingWork(database, (what) => repairs.push(what))).toBeGreaterThanOrEqual(2);
    expect(repairs.length).toBeGreaterThanOrEqual(2);

    const expiry = await rows(`SELECT 1 FROM outbox WHERE work_key = $1 AND completed_at IS NULL`, [
      `hold.expire:${hold?.id}`,
    ]);
    expect(expiry.length).toBe(1);
    const allocation = await rows<{ payload: { section: string } }>(
      `SELECT payload FROM outbox
        WHERE event_id = $1 AND type = 'waitlist.allocate' AND work_key LIKE 'waitlist.allocate:repair-%:B'`,
      [eventId],
    );
    expect(allocation.length).toBe(1);
    expect(allocation[0]?.payload).toEqual({ section: 'B' });

    expect(await repairMissingWork(database)).toBe(0);
  });

  it('a finished expiry row of a hold that is still active is reopened', async () => {
    const [hold] = await rows<{ id: string }>(
      `INSERT INTO holds (event_id, user_id, created_at, expires_at)
       SELECT $1, 'reopen-user', t - interval '11 minutes', t - interval '1 minute' FROM (SELECT clock_timestamp() t) c
       RETURNING id::text`,
      [eventId],
    );
    await rows(
      `INSERT INTO outbox (work_key, type, event_id, payload, created_at, available_at, published_at, completed_at)
       VALUES ($1, 'hold.expire', $2, jsonb_build_object('holdId', $3::text), clock_timestamp(), clock_timestamp(),
               clock_timestamp(), clock_timestamp())`,
      [`hold.expire:${hold?.id}`, eventId, hold?.id],
    );
    expect(await repairMissingWork(database)).toBeGreaterThanOrEqual(1);
    const [after] = await rows<{ completed_at: Date | null; published_at: Date | null }>(
      'SELECT completed_at, published_at FROM outbox WHERE work_key = $1',
      [`hold.expire:${hold?.id}`],
    );
    expect(after).toEqual({ completed_at: null, published_at: null });
  });
});

describe('cleanUp', () => {
  it('clean-up removes only what is over', async () => {
    const user = `cleanup-${randomUUID()}`;
    await rows(
      `INSERT INTO idempotency_records (user_id, key, fingerprint, response_status, response_body, created_at, expires_at)
       SELECT $1, k, 'f', 200, '{}', t - interval '24 hours', t
         FROM (VALUES ('expired', clock_timestamp() - interval '1 minute'),
                      ('live', clock_timestamp() + interval '1 hour')) v(k, t)`,
      [user],
    );
    const insert = async (name: string, completedAgo: string | null) =>
      rows(
        `INSERT INTO outbox (work_key, type, event_id, payload, created_at, available_at, completed_at)
         VALUES ($1, 'waitlist.allocate', $2, '{"section":"A"}'::jsonb, clock_timestamp() - interval '2 days',
                 clock_timestamp() - interval '2 days',
                 CASE WHEN $3::text IS NULL THEN NULL ELSE clock_timestamp() - $3::interval END)`,
        [`waitlist.allocate:${name}:A`, eventId, completedAgo],
      );
    await insert('old-done', '25 hours');
    await insert('recent-done', '1 hour');
    await insert('old-pending', null);

    const removed = await cleanUp(database, 1);
    expect(removed.idempotencyRecords).toBeGreaterThanOrEqual(1);
    expect(removed.outboxRows).toBeGreaterThanOrEqual(1);

    const keys = await rows<{ key: string }>('SELECT key FROM idempotency_records WHERE user_id = $1', [user]);
    expect(keys.map((row) => row.key)).toEqual(['live']);
    const left = await rows<{ work_key: string }>(
      `SELECT work_key FROM outbox WHERE event_id = $1 AND work_key IN
         ('waitlist.allocate:old-done:A', 'waitlist.allocate:recent-done:A', 'waitlist.allocate:old-pending:A')
       ORDER BY work_key`,
      [eventId],
    );
    expect(left.map((row) => row.work_key)).toEqual([
      'waitlist.allocate:old-pending:A',
      'waitlist.allocate:recent-done:A',
    ]);
    await rows('DELETE FROM idempotency_records WHERE user_id = $1', [user]);
  });
});
