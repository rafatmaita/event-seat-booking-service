import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { joinWaitlist, leaveWaitlist, me, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

describe('waitlist order', () => {
  it('20 people joining at once get positions 1 to 20', async () => {
    const users = Array.from({ length: 20 }, () => newUser('joiner'));
    const answers = await Promise.all(users.map((user) => joinWaitlist(eventId, user, 'C', 1)));
    expect(answers.map((a) => a.status)).toEqual(Array(20).fill(201));

    const positions = answers.map((a) => a.body.position).sort((a, b) => a - b);
    expect(positions).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

    // The position a user was told matches the order of seq, and GET /me agrees.
    const bySeq = await rows(`SELECT id::text AS id FROM waitlist_entries WHERE event_id = $1 ORDER BY seq`, [eventId]);
    const told = Object.fromEntries(answers.map((a) => [a.body.entryId, a.body.position]));
    expect(bySeq.map((r) => told[r.id as string])).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const shown = await Promise.all(users.map(async (user, i) => (await me(user)).body.waitlist[0].position === answers[i]!.body.position));
    expect(shown).toEqual(Array(20).fill(true));
  });

  it('when the first leaves, the others move up', async () => {
    const [first, second, third] = [newUser('first'), newUser('second'), newUser('third')];
    const entry = await joinWaitlist(eventId, first, 'E', 1);
    await joinWaitlist(eventId, second, 'E', 2);
    await joinWaitlist(eventId, third, 'E', 3);
    expect((await me(third)).body.waitlist).toMatchObject([{ section: 'E', count: 3, status: 'waiting', position: 3 }]);

    expect((await leaveWaitlist(entry.body.entryId, first)).status).toBe(204);
    expect((await me(first)).body.waitlist).toEqual([]);
    expect((await me(second)).body.waitlist).toMatchObject([{ position: 1 }]);
    expect((await me(third)).body.waitlist).toMatchObject([{ position: 2 }]);
  });

  it('positions are counted per section', async () => {
    const [a, b] = [newUser('a'), newUser('b')];
    await joinWaitlist(eventId, a, 'A', 1);
    expect((await joinWaitlist(eventId, b, 'B', 1)).body.position).toBe(1);
  });
});
