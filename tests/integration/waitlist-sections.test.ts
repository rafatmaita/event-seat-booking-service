import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cancel, confirm, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  expireIn,
  lockEvent,
  rows,
  waitFor,
  waitUntilQuiet,
} from '../support/db.js';

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

/** Books every seat in a section except `open`, so that only those seats can ever be offered. */
async function fillSection(section: string, open: string[]): Promise<void> {
  const seats = (
    await rows(
      `SELECT seat_id FROM seats WHERE event_id = $1 AND section = $2 AND seat_id <> ALL ($3) ORDER BY row_no, seat_no`,
      [eventId, section, open],
    )
  ).map((r) => r.seat_id as string);
  for (let i = 0; i < seats.length; i += 6) {
    const user = newUser('filler');
    expect((await confirm(await mustHold(eventId, user, seats.slice(i, i + 6)), user)).status).toBe(200);
  }
}
const offerOf = async (user: string) => (await me(user)).body.activeHold;
const stateOf = async (seatId: string) =>
  (await rows(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = $2`, [eventId, seatId]))[0]?.state;

describe('offers per section', () => {
  it("one hold across two sections serves each section's own queue", async () => {
    await fillSection('A', ['A-1-1']);
    await fillSection('B', ['B-1-1']);
    const [owner, inA, inB] = [newUser('owner'), newUser('in-a'), newUser('in-b')];
    const holdId = await mustHold(eventId, owner, ['A-1-1', 'B-1-1', 'C-1-1']);
    await joinWaitlist(eventId, inA, 'A', 1);
    await joinWaitlist(eventId, inB, 'B', 1);

    expect((await cancel(holdId, owner)).status).toBe(204);
    // No one waits in C: its seat is on sale again the moment the cancel has committed, before any worker runs.
    expect(await stateOf('C-1-1')).toBe('free');

    await waitUntilQuiet(eventId);
    expect(await offerOf(inA)).toMatchObject({ seatIds: ['A-1-1'], fromWaitlist: true });
    expect(await offerOf(inB)).toMatchObject({ seatIds: ['B-1-1'], fromWaitlist: true });
    expect(await stateOf('C-1-1')).toBe('free');
  });

  it('an offer can be confirmed, and one that lapses goes to the next person', async () => {
    await fillSection('A', ['A-1-1']);
    const [owner, first, second] = [newUser('owner'), newUser('first'), newUser('second')];
    const holdId = await mustHold(eventId, owner, ['A-1-1']);
    const entry = (await joinWaitlist(eventId, first, 'A', 1)).body.entryId;
    await joinWaitlist(eventId, second, 'A', 1);
    await cancel(holdId, owner);
    const firstOffer = await waitFor('the first offer', () => offerOf(first));
    expect(firstOffer.seatIds).toEqual(['A-1-1']);
    expect(await offerOf(second)).toBeNull();

    await expireIn(firstOffer.holdId, 50);
    const secondOffer = await waitFor('the second offer', () => offerOf(second));
    expect(secondOffer).toMatchObject({ seatIds: ['A-1-1'], fromWaitlist: true });
    await waitUntilQuiet(eventId);

    const confirmed = await confirm(secondOffer.holdId, second);
    expect(confirmed.status).toBe(200);
    expect((await me(second)).body.bookings).toMatchObject([{ seatIds: ['A-1-1'] }]);
    // The lapsed offer is not given again: the entry stays offered and the first user is not back in the queue.
    expect(await rows(`SELECT status FROM waitlist_entries WHERE id = $1::uuid`, [entry])).toEqual([{ status: 'offered' }]);
    expect((await me(first)).body.waitlist).toEqual([]);
    expect(await stateOf('A-1-1')).toBe('booked');
  });
});

describe('GET /me while an offer exists', () => {
  it('shows the offer as the active hold and the entry as offered, and neither once the offer is overdue', async () => {
    await fillSection('A', ['A-1-1']);
    const [owner, waiter] = [newUser('owner'), newUser('waiter')];
    const holdId = await mustHold(eventId, owner, ['A-1-1']);
    const entry = (await joinWaitlist(eventId, waiter, 'A', 1)).body.entryId;
    await cancel(holdId, owner);
    const offer = await waitFor('the offer', () => offerOf(waiter));

    expect(offer).toEqual({
      holdId: expect.any(String),
      seatIds: ['A-1-1'],
      expiresAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
      fromWaitlist: true,
    });
    expect((await me(waiter)).body.waitlist).toEqual([
      { entryId: entry, section: 'A', count: 1, status: 'offered', position: null },
    ]);

    // While the event is locked no worker can release the offer, so it is overdue and still unprocessed.
    const unlock = await lockEvent(eventId);
    try {
      await expireIn(offer.holdId, 0);
      const overdue = (await me(waiter)).body;
      expect([overdue.activeHold, overdue.waitlist]).toEqual([null, []]);
    } finally {
      await unlock();
    }
  });

  it('drops the entry when the offer is cancelled, and the seat is on sale again', async () => {
    await fillSection('A', ['A-1-1']);
    const [owner, waiter] = [newUser('owner'), newUser('waiter')];
    const holdId = await mustHold(eventId, owner, ['A-1-1']);
    await joinWaitlist(eventId, waiter, 'A', 1);
    await cancel(holdId, owner);
    const offer = await waitFor('the offer', () => offerOf(waiter));

    expect((await cancel(offer.holdId, waiter)).status).toBe(204);
    await waitUntilQuiet(eventId);

    const after = (await me(waiter)).body;
    expect([after.activeHold, after.waitlist]).toEqual([null, []]);
    expect(await stateOf('A-1-1')).toBe('free');
  });
});
