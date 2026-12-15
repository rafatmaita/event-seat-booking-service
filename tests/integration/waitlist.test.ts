import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cancel, confirm, hold, joinWaitlist, leaveWaitlist, me, mustHold, newUser, request } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, expireIn, lockEvent, rows, sleep, waitFor, waitUntilQuiet } from '../support/db.js';

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

const row = (section: string, rowNo: number, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${section}-${rowNo}-${from + i}`);

/** Books every seat in a section except `open`, so that only those seats can ever be offered. */
async function fillSection(section: string, open: string[]): Promise<void> {
  const seats = (await rows(`SELECT seat_id FROM seats WHERE event_id = $1 AND section = $2 AND seat_id <> ALL ($3) ORDER BY row_no, seat_no`,
    [eventId, section, open])).map((r) => r.seat_id as string);
  for (let i = 0; i < seats.length; i += 6) {
    const user = newUser('filler');
    expect((await confirm(await mustHold(eventId, user, seats.slice(i, i + 6)), user)).status).toBe(200);
  }
}
const offerOf = async (user: string) => (await me(user)).body.activeHold;

describe('R7: released seats go to the waitlist', () => {
  it('first entry that fits wins, entries that do not fit are skipped, adjacent seats are preferred', async () => {
    const open = row('A', 1, 1, 5);
    await fillSection('A', open);
    const owner = newUser('owner');
    const holdId = await mustHold(eventId, owner, open);
    const users = { six: newUser('six'), three: newUser('three'), two: newUser('two'), one: newUser('one') };
    await joinWaitlist(eventId, users.six, 'A', 6);
    await joinWaitlist(eventId, users.three, 'A', 3);
    await joinWaitlist(eventId, users.two, 'A', 2);
    await joinWaitlist(eventId, users.one, 'A', 1);

    await cancel(holdId, owner);
    await waitUntilQuiet(eventId);

    expect(await offerOf(users.three)).toMatchObject({ seatIds: row('A', 1, 1, 3), fromWaitlist: true });
    expect(await offerOf(users.two)).toMatchObject({ seatIds: row('A', 1, 4, 5), fromWaitlist: true });
    expect(await offerOf(users.six)).toBeNull();
    expect((await me(users.six)).body.waitlist).toMatchObject([{ status: 'waiting', position: 1 }]);
    expect((await me(users.one)).body.waitlist).toMatchObject([{ status: 'waiting', position: 2 }]);
  });

  it('seats that are not adjacent are still offered when nothing better exists', async () => {
    const open = ['A-1-1', 'A-1-3'];
    await fillSection('A', open);
    const [owner, waiter] = [newUser('owner'), newUser('waiter')];
    const holdId = await mustHold(eventId, owner, open);
    await joinWaitlist(eventId, waiter, 'A', 2);
    await cancel(holdId, owner);
    await waitUntilQuiet(eventId);
    expect((await offerOf(waiter)).seatIds).toEqual(open);
  });

  it('a stranger cannot take a released seat before the waitlist is served', async () => {
    const [owner, waiter, stranger] = [newUser('owner'), newUser('waiter'), newUser('stranger')];
    const holdId = await mustHold(eventId, owner, ['D-1-1']);
    await joinWaitlist(eventId, waiter, 'D', 1);
    // Queue the cancel and the stranger behind the event lock, ahead of any worker.
    const unlock = await lockEvent(eventId);
    const cancelling = cancel(holdId, owner);
    await sleep(150);
    const snatching = hold(eventId, stranger, ['D-1-1']);
    await sleep(150);
    await unlock();
    expect((await cancelling).status).toBe(204);
    expect((await snatching).body.error).toMatchObject({ code: 'SEAT_UNAVAILABLE', unavailable: ['D-1-1'] });
    await waitUntilQuiet(eventId);
    expect((await offerOf(waiter)).fromWaitlist).toBe(true);
  });

  it('an expired hold is offered too, and unclaimed seats go back on sale', async () => {
    const [owner, waiter] = [newUser('owner'), newUser('waiter')];
    await fillSection('B', ['B-1-1', 'B-1-2']);
    const holdId = await mustHold(eventId, owner, ['B-1-1', 'B-1-2']);
    await joinWaitlist(eventId, waiter, 'B', 1);
    await expireIn(holdId, 50);
    await waitFor('the offer', () => offerOf(waiter));
    await waitUntilQuiet(eventId);
    expect((await offerOf(waiter)).seatIds).toEqual(['B-1-1']);
    expect(await rows(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'B-1-2'`, [eventId])).toEqual([{ state: 'free' }]);
  });

  it('with nobody waiting, cancelled seats can be held again at once', async () => {
    const [owner, next] = [newUser('owner'), newUser('next')];
    const holdId = await mustHold(eventId, owner, ['C-1-1']);
    expect((await cancel(holdId, owner)).status).toBe(204);
    expect((await hold(eventId, next, ['C-1-1'])).status).toBe(201);
  });

  it('a waiting user who already has a hold is skipped, keeps the place, and is reconsidered when it ends', async () => {
    const open = row('A', 1, 1, 2);
    await fillSection('A', open);
    const [owner, busy, later] = [newUser('owner'), newUser('busy'), newUser('later')];
    const holdId = await mustHold(eventId, owner, open);
    const busyHold = await mustHold(eventId, busy, ['E-5-5']);
    await joinWaitlist(eventId, busy, 'A', 1);
    await joinWaitlist(eventId, later, 'A', 1);
    await cancel(holdId, owner);
    await waitUntilQuiet(eventId);
    expect((await offerOf(later)).seatIds).toEqual(['A-1-1']);
    expect((await me(busy)).body.waitlist).toMatchObject([{ status: 'waiting', position: 1 }]);

    await confirm(busyHold, busy);
    await waitUntilQuiet(eventId);
    expect(await offerOf(busy)).toMatchObject({ seatIds: ['A-1-2'], fromWaitlist: true });
  });
});

describe('R7 edge cases', () => {
  it('a waiting user whose own hold is overdue but unprocessed still keeps their turn', async () => {
    await fillSection('D', ['D-1-1']);
    const [owner, first, second] = [newUser('owner'), newUser('first'), newUser('second')];
    const ownerHold = await mustHold(eventId, owner, ['D-1-1']);
    const firstHold = await mustHold(eventId, first, ['A-1-1']);
    await joinWaitlist(eventId, first, 'D', 1);
    await joinWaitlist(eventId, second, 'D', 1);
    await expireIn(firstHold, 0);
    // The hold is overdue, but its expiry work is delayed: exactly what a slow or restarted worker looks like.
    await rows(`UPDATE outbox SET available_at = clock_timestamp() + interval '5 seconds' WHERE work_key = $1 AND completed_at IS NULL`, [`hold.expire:${firstHold}`]);
    if ((await rows('SELECT status FROM holds WHERE id = $1', [firstHold]))[0].status !== 'active') return; // worker was faster
    await cancel(ownerHold, owner);
    await waitUntilQuiet(eventId);
    expect((await offerOf(first))?.seatIds).toEqual(['D-1-1']);
    expect(await offerOf(second)).toBeNull();
  });

  it.each(['cancel', 'expiry'])('a holder who also waits in the same section is served after %s', async (how) => {
    await fillSection('B', ['B-1-1']);
    const user = newUser('both');
    const holdId = await mustHold(eventId, user, ['B-1-1']);
    await joinWaitlist(eventId, user, 'B', 1);
    if (how === 'cancel') expect((await cancel(holdId, user)).status).toBe(204);
    else await expireIn(holdId, 20);
    const offer = await waitFor('the offer', async () => {
      const current = await offerOf(user);
      return current?.fromWaitlist && current;
    });
    expect(offer.seatIds).toEqual(['B-1-1']);
    expect((await me(user)).body.waitlist).toMatchObject([{ section: 'B', count: 1, status: 'offered', position: null }]);
  });
});

describe('waitlist endpoints', () => {
  it('one waiting entry per section; leaving is safe to repeat and private to its owner', async () => {
    const [user, other] = [newUser('w'), newUser('x')];
    const entry = await joinWaitlist(eventId, user, 'B', 2);
    expect(entry.status).toBe(201);
    expect(entry.body).toMatchObject({ entryId: expect.any(String), section: 'B', count: 2, status: 'waiting', position: 1 });
    const again = await joinWaitlist(eventId, user, 'B', 1);
    expect([again.status, again.body.error.code]).toEqual([409, 'ALREADY_ON_WAITLIST']);
    expect((await joinWaitlist(eventId, user, 'C', 1)).status).toBe(201);

    const foreign = await leaveWaitlist(entry.body.entryId, other);
    expect([foreign.status, foreign.body.error.code]).toEqual([404, 'WAITLIST_ENTRY_NOT_FOUND']);
    for (let i = 0; i < 2; i++) {
      const left = await leaveWaitlist(entry.body.entryId, user);
      expect([left.status, left.text]).toEqual([204, '']);
    }
    expect((await joinWaitlist(eventId, user, 'B', 1)).status).toBe(201);
  });

  it.each([[{ section: 'F', count: 1 }], [{ section: 'A', count: 0 }], [{ section: 'A', count: 7 }], [{ section: 'A', count: 1.5 }], [{ section: 'A', count: '2' }], [{}]])(
    'rejects %j', async (body) => {
      const response = await request('POST', `/events/${eventId}/waitlist`, { user: newUser('bad'), body });
      expect([response.status, response.body.error.code]).toEqual([400, 'INVALID_REQUEST']);
    });
});
