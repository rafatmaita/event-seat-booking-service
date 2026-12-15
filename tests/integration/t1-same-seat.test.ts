import { afterAll, beforeAll, expect, it } from 'vitest';
import { hold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(() => dropTestEvent(eventId));

it('T1: 200 users request the same seat at once; exactly one gets it', async () => {
  const responses = await Promise.all(Array.from({ length: 200 }, () => hold(eventId, newUser('t1'), ['B-4-7'])));

  expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
  const losers = responses.filter((r) => r.status === 409);
  expect(losers).toHaveLength(199);
  for (const loser of losers) {
    expect(loser.body.error).toMatchObject({ code: 'SEAT_UNAVAILABLE', unavailable: ['B-4-7'] });
  }

  // Both API instances took part; otherwise this would not prove anything about cross-process safety.
  expect(new Set(responses.map((r) => r.instance)).size).toBe(2);

  const winner = responses.find((r) => r.status === 201)!;
  expect(await rows('SELECT id, status FROM holds WHERE event_id = $1', [eventId])).toEqual([
    { id: winner.body.holdId, status: 'active' },
  ]);
  expect(await rows(`SELECT seat_id, hold_id FROM seats WHERE event_id = $1 AND state <> 'free'`, [eventId])).toEqual([
    { seat_id: 'B-4-7', hold_id: winner.body.holdId },
  ]);
  expect(await rows('SELECT id FROM bookings WHERE event_id = $1', [eventId])).toEqual([]);
  await expectNoViolations(eventId);
});
