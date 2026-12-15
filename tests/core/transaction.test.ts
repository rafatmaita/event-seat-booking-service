import { randomUUID } from 'node:crypto';
import { createDatabase, createInTransaction, isTemporaryDatabaseError } from '@booking/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEvent, db, dropTestEvent, lockEvent, rows, sleep, waitFor } from '../support/db.js';
import { env } from '../support/env.js';

const applicationName = `transaction-test-${randomUUID()}`;
const database = createDatabase({ url: env.databaseUrl, poolSize: 3, applicationName });
const inTransaction = createInTransaction(database);
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent();
});
afterAll(async () => {
  await dropTestEvent(eventId);
  await database.$disconnect();
});

const isLater = async (later: string, earlier: string) =>
  (await rows<{ later: boolean }>('SELECT $1::timestamptz > $2::timestamptz AS later', [later, earlier]))[0]?.later;

const caught = async (work: () => Promise<unknown>): Promise<unknown> => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('expected the work to fail');
};

describe('lockEvent and the clock', () => {
  it('the clock is read after the lock is granted', async () => {
    const unlock = await lockEvent(eventId);
    const waiting = inTransaction((tx) => tx.lockEvent(eventId));
    await sleep(300);
    const [{ noted }] = (await rows<{ noted: string }>('SELECT clock_timestamp()::text AS noted')) as [
      { noted: string },
    ];
    await unlock();
    const locked = await waiting;
    expect(locked?.eventId).toBe(eventId);
    expect(await isLater(locked?.now ?? '', noted)).toBe(true);
  });

  it('an event that does not exist gives null', async () => {
    expect(await inTransaction((tx) => tx.lockEvent('no-such-event'))).toBeNull();
  });

  it('a lock that cannot be obtained is a temporary error', async () => {
    const unlock = await lockEvent(eventId);
    const started = Date.now();
    try {
      const error = await caught(() => inTransaction((tx) => tx.lockEvent(eventId)));
      expect(Date.now() - started).toBeGreaterThan(9_000);
      expect(Date.now() - started).toBeLessThan(14_000);
      expect(isTemporaryDatabaseError(error)).toBe(true);
    } finally {
      await unlock();
    }
  }, 20_000);

  it('takes the event lock with the exact statement that T2 looks for', async () => {
    const unlock = await lockEvent(eventId);
    const waiting = inTransaction((tx) => tx.lockEvent(eventId));
    try {
      const queries = await waitFor('a transaction waiting for the event lock', async () => {
        const found = await rows<{ query: string }>(
          `SELECT query FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`,
          [applicationName],
        );
        return found.length > 0 ? found.map((row) => row.query) : undefined;
      });
      expect(queries).toEqual(['SELECT 1 FROM events WHERE id = $1 FOR NO KEY UPDATE']);
    } finally {
      await unlock();
    }
    await waiting;
  });
});

describe('work items', () => {
  it('work with the same key is inserted once', async () => {
    await inTransaction(async (tx) => {
      const locked = await tx.lockEvent(eventId);
      if (!locked) throw new Error('event missing');
      const work = { cause: 'cause-1', section: 'B' as const, correlationId: null };
      await tx.enqueueAllocation(locked, work);
      await tx.enqueueAllocation(locked, work);
    });
    const found = await rows(`SELECT * FROM outbox WHERE event_id = $1 AND work_key LIKE 'waitlist.allocate:%'`, [
      eventId,
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      work_key: 'waitlist.allocate:cause-1:B',
      type: 'waitlist.allocate',
      completed_at: null,
    });
  });

  it('hold expiry work is due when the hold expires, and completing it is recorded', async () => {
    const holdId = randomUUID();
    await db.query(
      `INSERT INTO holds (id, event_id, user_id, created_at, expires_at)
       SELECT $1, $2, 'someone', t, t + interval '10 minutes'
         FROM (SELECT clock_timestamp() AS t OFFSET 0) c`,
      [holdId, eventId],
    );
    await inTransaction(async (tx) => {
      const locked = await tx.lockEvent(eventId);
      if (!locked) throw new Error('event missing');
      await tx.enqueueHoldExpiry(locked, { holdId, correlationId: 'request-1' });
    });
    const [work] = await rows<{ available_ok: boolean; correlation_id: string; payload: unknown }>(
      `SELECT o.available_at = h.expires_at AS available_ok, o.correlation_id, o.payload
         FROM outbox o JOIN holds h ON h.id = $1 WHERE o.work_key = $2`,
      [holdId, `hold.expire:${holdId}`],
    );
    expect(work).toEqual({ available_ok: true, correlation_id: 'request-1', payload: { holdId } });

    await inTransaction(async (tx) => {
      const locked = await tx.lockEvent(eventId);
      if (!locked) throw new Error('event missing');
      await tx.completeWork(locked, `hold.expire:${holdId}`);
    });
    const [done] = await rows<{ completed_at: string | null }>(`SELECT completed_at FROM outbox WHERE work_key = $1`, [
      `hold.expire:${holdId}`,
    ]);
    expect(done?.completed_at).not.toBeNull();
  });

  it('a transaction that fails leaves nothing behind', async () => {
    await caught(() =>
      inTransaction(async (tx) => {
        const locked = await tx.lockEvent(eventId);
        if (!locked) throw new Error('event missing');
        await tx.enqueueAllocation(locked, { cause: 'rolled-back', section: 'C', correlationId: null });
        throw new Error('business step failed');
      }),
    );
    expect(await rows(`SELECT 1 FROM outbox WHERE work_key = 'waitlist.allocate:rolled-back:C'`)).toEqual([]);
  });
});

describe('isTemporaryDatabaseError', () => {
  const terminateOwnConnections = () =>
    db.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND pid <> pg_backend_pid()`,
      [applicationName],
    );

  it('a connection ended by the server is a temporary error, and the pool recovers', async () => {
    const error = await caught(() =>
      inTransaction(async (tx) => {
        await tx.lockEvent(eventId);
        await terminateOwnConnections();
        await tx.readClock();
      }),
    );
    expect(isTemporaryDatabaseError(error)).toBe(true);
    expect(await inTransaction((tx) => tx.lockEvent(eventId))).not.toBeNull();
  });

  it('a session ended by the idle-in-transaction timeout is a temporary error', async () => {
    const error = await caught(() =>
      inTransaction(async (tx) => {
        await tx.lockEvent(eventId);
        await sleep(6_000); // the connection allows 5 s of idleness inside a transaction
        await tx.readClock();
      }),
    );
    expect(isTemporaryDatabaseError(error)).toBe(true);
    expect(await inTransaction((tx) => tx.lockEvent(eventId))).not.toBeNull();
  }, 20_000);

  it('a mistake in the query or the code is not temporary', async () => {
    const sqlError = await caught(() => database.$queryRawUnsafe('SELECT 1 / 0'));
    expect(isTemporaryDatabaseError(sqlError)).toBe(false);
    expect(isTemporaryDatabaseError(new TypeError('x is not a function'))).toBe(false);
    expect(isTemporaryDatabaseError(new Error('Client was closed by the application'))).toBe(false);
    expect(isTemporaryDatabaseError('Connection terminated unexpectedly')).toBe(false);
    expect(isTemporaryDatabaseError(undefined)).toBe(false);
  });
});
