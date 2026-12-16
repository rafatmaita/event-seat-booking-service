import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hold, me, newUser } from '../support/api.js';
import { queueLength } from '../support/broker.js';
import { createTestEvent, dropTestEvent, expectNoViolations, lockEvent, rows, waitFor } from '../support/db.js';
import { killServices, restoreServices, waitForStack } from '../support/services.js';

let eventId: string;
let deadLettersBefore: number;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  try {
    await restoreServices(['api-1', 'api-2', 'gateway']);
    await waitForStack();
  } finally {
    await dropTestEvent(eventId);
  }
});
afterAll(async () => expect(await queueLength('booking.dlq')).toBe(deadLettersBefore));

const holdsOf = (user: string) =>
  rows<{ id: string; status: string }>(`SELECT id, status FROM holds WHERE event_id = $1 AND user_id = $2`, [
    eventId,
    user,
  ]);

describe('R9 and R5: an API instance dies', () => {
  it('a keyed request survives an API crash', async () => {
    const user = newUser('crash');
    const key = `key-${user}`;
    const unlock = await lockEvent(eventId);
    let first: Promise<Awaited<ReturnType<typeof hold>> | null>;
    try {
      // The request gets through the limiter and the key check, and then waits for the event lock inside its transaction.
      first = hold(eventId, user, ['A-1-1'], key).catch(() => null);
      await waitFor(
        'an API instance to wait for the event lock',
        async () =>
          (
            await rows(
              `SELECT 1 FROM pg_stat_activity WHERE application_name LIKE 'api-%' AND wait_event_type = 'Lock'`,
            )
          ).length > 0,
        15_000,
      );
      await killServices(['api-1', 'api-2']);
    } finally {
      await unlock();
    }
    const lost = await first;
    console.log(
      `the request that was waiting when both APIs were killed ended with ${lost === null ? 'a network error' : lost.status}`,
    );
    // Whatever the dead process left in PostgreSQL (nothing, or a transaction that finished on its own), the retry ends in one hold.
    await restoreServices(['api-1', 'api-2', 'gateway']);
    await waitForStack();
    console.log(
      `holds of the user before the retry: ${(await holdsOf(user)).length} (1 means the killed request's transaction finished on its own)`,
    );
    const retry = await hold(eventId, user, ['A-1-1'], key);
    expect(retry.status).toBe(201);
    expect(await holdsOf(user)).toHaveLength(1);
    expect((await me(user)).body.activeHold?.holdId).toBe(retry.body.holdId);
    const again = await hold(eventId, user, ['A-1-1'], key);
    expect([again.status, again.text]).toEqual([201, retry.text]);
    await expectNoViolations(eventId);
  }, 180_000);

  it('a lost response is replayed', async () => {
    const user = newUser('lost');
    const key = `key-${user}`;
    const first = await hold(eventId, user, ['A-2-1'], key);
    expect(first.status).toBe(201);

    await killServices(['api-1', 'api-2']);
    await restoreServices(['api-1', 'api-2', 'gateway']);
    await waitForStack();

    const retry = await hold(eventId, user, ['A-2-1'], key);
    expect([retry.status, retry.text]).toEqual([first.status, first.text]);
    expect(await holdsOf(user)).toHaveLength(1);
    await expectNoViolations(eventId);
  }, 180_000);
});
