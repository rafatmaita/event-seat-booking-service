import { randomUUID } from 'node:crypto';
import { createDatabase, createOutbox, repairMissingWork } from '@booking/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent, rows } from '../support/db.js';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

const database = createDatabase({
  url: env.databaseUrl,
  poolSize: 3,
  applicationName: `maintenance-failures-${randomUUID()}`,
});
const events: string[] = [];

// Live workers would repair and publish these rows themselves, so they stay stopped for this file.
beforeAll(async () => {
  await killWorkers();
  events.push(await createTestEvent(), await createTestEvent());
});
afterAll(async () => {
  for (const eventId of events) await dropTestEvent(eventId);
  await database.$disconnect();
  await startWorkers();
});

const overdueHold = async (eventId: string): Promise<string> => {
  const [hold] = await rows<{ id: string }>(
    `INSERT INTO holds (event_id, user_id, created_at, expires_at)
     SELECT $1, $2, t - interval '11 minutes', t - interval '1 minute' FROM (SELECT clock_timestamp() t) c
     RETURNING id::text`,
    [eventId, `repair-${randomUUID()}`],
  );
  if (!hold) throw new Error('insert failed');
  return hold.id;
};
const expiryRows = (holdId: string) =>
  rows('SELECT 1 FROM outbox WHERE work_key = $1 AND completed_at IS NULL', [`hold.expire:${holdId}`]);

describe('repairMissingWork when one event fails', () => {
  it('still repairs the other events, and reports the failure with its event', async () => {
    const [first, second] = events as [string, string];
    const holds = [await overdueHold(first), await overdueHold(second)];
    const failures: { eventId: string }[] = [];

    await repairMissingWork(
      database,
      (_what, eventId) => {
        if (eventId === first) throw new Error('the report failed');
      },
      (_error, eventId) => failures.push({ eventId }),
    );

    expect(failures).toEqual([{ eventId: first }]);
    expect(await expiryRows(holds[1] as string)).toHaveLength(1);
  });

  it('without a failure handler, every event is tried and the first failure is thrown', async () => {
    const [first, second] = events as [string, string];
    await rows(`DELETE FROM outbox WHERE event_id = ANY ($1)`, [events]);
    const holds = [await overdueHold(first), await overdueHold(second)];

    await expect(
      repairMissingWork(database, (_what, eventId) => {
        if (eventId === first) throw new Error('the report failed');
      }),
    ).rejects.toThrow('the report failed');

    expect(await expiryRows(holds[1] as string)).toHaveLength(1);
  });
});

describe('an outbox row that does not parse', () => {
  it('is logged with its id and not published', async () => {
    const [eventId] = events as [string];
    const [row] = await rows<{ id: string }>(
      `INSERT INTO outbox (work_key, type, event_id, payload, schema_version, created_at, available_at)
       VALUES ('waitlist.allocate:bad:A', 'waitlist.allocate', $1, '{"section":"A"}'::jsonb, 2,
               clock_timestamp() - interval '1 minute', clock_timestamp() - interval '1 minute')
       RETURNING id::text`,
      [eventId],
    );
    const logged: { fields: object; message: string }[] = [];
    const outbox = createOutbox(database, { error: (fields, message) => logged.push({ fields, message }) });

    const claimed = await outbox.claimDue(50);

    expect(claimed.map((work) => work.envelope.messageId)).not.toContain(row?.id);
    expect(logged.map((line) => line.fields)).toContainEqual({ messageId: row?.id });
  });
});
