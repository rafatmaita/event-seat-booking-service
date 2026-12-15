import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { joinWaitlist, leaveWaitlist, me, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

describe('two simultaneous joins by the same user in the same section', () => {
  it('give one 201 and one 409 ALREADY_ON_WAITLIST, and one waiting entry', async () => {
    const user = newUser('twin');
    const answers = await Promise.all([joinWaitlist(eventId, user, 'C', 2), joinWaitlist(eventId, user, 'C', 3)]);
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409]);
    expect(answers.find((a) => a.status === 409)?.body.error.code).toBe('ALREADY_ON_WAITLIST');
    expect(await rows(`SELECT status FROM waitlist_entries WHERE event_id = $1 AND user_id = $2`, [eventId, user])).toEqual([
      { status: 'waiting' },
    ]);
  });
});

describe('an entry id in capital letters', () => {
  it('cancels like the lowercase id', async () => {
    const user = newUser('upper-entry');
    const entryId: string = (await joinWaitlist(eventId, user, 'D', 1)).body.entryId;
    expect((await leaveWaitlist(entryId.toUpperCase(), user)).status).toBe(204);
    expect(await rows(`SELECT status FROM waitlist_entries WHERE id = $1`, [entryId])).toEqual([{ status: 'cancelled' }]);
    expect((await me(user)).body.waitlist).toEqual([]);
    expect((await leaveWaitlist(entryId, user)).status).toBe(204); // already cancelled: harmless, like the lowercase id
  });

  it("is still not found for someone else's entry", async () => {
    const entryId: string = (await joinWaitlist(eventId, newUser('owner'), 'E', 1)).body.entryId;
    const answer = await leaveWaitlist(entryId.toUpperCase(), newUser('stranger'));
    expect([answer.status, answer.body.error.code]).toEqual([404, 'WAITLIST_ENTRY_NOT_FOUND']);
    expect(await rows(`SELECT status FROM waitlist_entries WHERE id = $1`, [entryId])).toEqual([{ status: 'waiting' }]);
  });
});
