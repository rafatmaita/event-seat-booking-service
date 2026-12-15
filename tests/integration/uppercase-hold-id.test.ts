import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancel, confirm, me, mustHold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

const expiryDone = async (holdId: string) =>
  (await rows(`SELECT completed_at IS NOT NULL AS done FROM outbox WHERE work_key = $1`, [`hold.expire:${holdId}`]))[0]
    ?.done;

describe('a hold id in capital letters', () => {
  it('confirms like the lowercase id: the expiry work is completed and the same key replays', async () => {
    const user = newUser('upper');
    const holdId = await mustHold(eventId, user, ['C-1-1']);
    const first = await confirm(holdId.toUpperCase(), user, 'upper-key');
    expect(first.status).toBe(200);
    expect(await expiryDone(holdId)).toBe(true);
    const replay = await confirm(holdId, user, 'upper-key');
    expect([replay.status, replay.text]).toEqual([200, first.text]);
    expect((await me(user)).body.bookings).toHaveLength(1);
  });

  it('cancels like the lowercase id: the expiry work is completed', async () => {
    const user = newUser('upper-cancel');
    const holdId = await mustHold(eventId, user, ['C-1-2']);
    expect((await cancel(holdId.toUpperCase(), user)).status).toBe(204);
    expect(await expiryDone(holdId)).toBe(true);
  });
});
