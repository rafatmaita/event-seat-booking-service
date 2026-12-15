import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirm, hold, me, mustHold, newUser, seatMap } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, expireIn, lockEvent, rows } from '../support/db.js';

let eventId: string;
let otherEventId: string;
beforeAll(async () => {
  eventId = await createTestEvent();
  otherEventId = await createTestEvent();
});
afterAll(async () => {
  await expectNoViolations(eventId);
  await expectNoViolations(otherEventId);
  await dropTestEvent(eventId);
  await dropTestEvent(otherEventId);
});

describe('GET /me', () => {
  it('an overdue hold is neither active nor mine', async () => {
    const user = newUser('late');
    const holdId = await mustHold(eventId, user, ['B-1-1']);
    // The lock keeps the worker from releasing the hold while the test looks at it.
    const unlock = await lockEvent(eventId);
    try {
      await expireIn(holdId, 0);
      expect((await me(user)).body.activeHold).toBeNull();
      const seat = (await seatMap(eventId, user)).body.find((s: any) => s.seatId === 'B-1-1');
      expect(seat.status).toBe('held');
    } finally {
      await unlock();
    }
  });

  it('confirm with a key used for a hold is 422, and the hold stays active', async () => {
    const [user, key] = [newUser('reuse'), randomUUID()];
    const created = await hold(eventId, user, ['B-2-1'], key);
    expect(created.status).toBe(201);
    const response = await confirm(created.body.holdId, user, key);
    expect([response.status, response.body.error.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await rows('SELECT status FROM holds WHERE id = $1::uuid', [created.body.holdId])).toEqual([{ status: 'active' }]);
  });

  it('with active holds in two events, /me returns the newest', async () => {
    const user = newUser('two');
    await mustHold(eventId, user, ['B-3-1']);
    const newest = await mustHold(otherEventId, user, ['B-3-2']);
    expect((await me(user)).body.activeHold).toMatchObject({ holdId: newest, seatIds: ['B-3-2'], fromWaitlist: false });
  });
});
