import { randomUUID } from 'node:crypto';
import { createDatabase, isDeadlockError, isTemporaryDatabaseError } from '@booking/database';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestEvent, dropTestEvent } from '../support/db.js';
import { env } from '../support/env.js';

// The unit tests build the error by hand. This one makes PostgreSQL raise a real deadlock (40P01) through the
// application's own client, to see the shape that Prisma and the pg adapter give it.
const database = createDatabase({ url: env.databaseUrl, poolSize: 4, applicationName: `deadlock-${randomUUID()}` });
let events: [string, string];

beforeAll(async () => void (events = [await createTestEvent(), await createTestEvent()]));
afterAll(async () => {
  await Promise.all(events.map((id) => dropTestEvent(id)));
  await database.$disconnect();
});

it('a real deadlock is recognised as a deadlock and as temporary', async () => {
  const [first, second] = events;
  let ready = 0;
  let release!: () => void;
  const bothHoldTheirFirstRow = new Promise<void>((resolve) => (release = resolve));
  const arrive = () => {
    ready += 1;
    if (ready === 2) release();
  };

  const crossUpdate = (mine: string, theirs: string) =>
    database.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE events SET name = name WHERE id = ${mine}`;
      arrive();
      await bothHoldTheirFirstRow;
      await tx.$executeRaw`UPDATE events SET name = name WHERE id = ${theirs}`;
    });

  const outcomes = await Promise.allSettled([crossUpdate(first, second), crossUpdate(second, first)]);
  const failed = outcomes.filter((outcome) => outcome.status === 'rejected');
  expect(failed).toHaveLength(1); // PostgreSQL ends one of the two, the other goes on
  const error = (failed[0] as PromiseRejectedResult).reason;
  expect(isDeadlockError(error)).toBe(true);
  expect(isTemporaryDatabaseError(error)).toBe(true);
}, 30_000);
