import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancel, confirm, hold, me, mustHold, newUser, request, seatMap } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, expireIn, lockEvent, rows, sleep } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});
const codeOf = (r: { status: number; body: any }) => [r.status, r.body?.error?.code];

describe('seeded event', () => {
  it('is the Summer Concert at 20:00 in Amman, with 500 seats', async () => {
    const user = newUser('seed');
    expect((await request('GET', '/events/summer-concert-2027', { user })).body).toMatchObject({
      id: 'summer-concert-2027', name: 'Summer Concert', startsAt: expect.stringMatching(/^2027-06-20T17:00:00(\.000)?Z$/),
      timezone: 'Asia/Amman', sections: ['A', 'B', 'C', 'D', 'E'],
    });
    const seats = (await seatMap('summer-concert-2027', user)).body;
    expect(seats).toHaveLength(500);
    expect(new Set(seats.map((s: any) => s.seatId)).size).toBe(500);
  });

  it('lists the seats in the contract order: section, then row, then number (A-1-2 before A-1-10)', async () => {
    const expected = [...'ABCDE'].flatMap((section) =>
      Array.from({ length: 10 }, (_row, r) =>
        Array.from({ length: 10 }, (_seat, n) => `${section}-${r + 1}-${n + 1}`),
      ).flat(),
    );
    const seats = (await seatMap('summer-concert-2027', newUser('order'))).body;
    expect(seats.map((s: any) => s.seatId)).toEqual(expected);
  });
});

describe('creating a hold', () => {
  it('returns the contract shape, lasts exactly 10 minutes, and shows as mine or held', async () => {
    const [user, other] = [newUser('h'), newUser('o')];
    const created = await hold(eventId, user, ['B-4-8', 'B-4-7']);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ holdId: expect.any(String), seatIds: ['B-4-7', 'B-4-8'], status: 'active' });
    const [times] = await rows(`SELECT expires_at, expires_at - created_at = interval '10 minutes' AS exact,
      abs(extract(epoch FROM clock_timestamp() - created_at)) < 5 AS database_clock FROM holds WHERE id = $1`, [created.body.holdId]);
    expect(times).toMatchObject({ exact: true, database_clock: true });
    expect(new Date(created.body.expiresAt).getTime()).toBe(times.expires_at.getTime());
    expect(created.body.expiresAt).toMatch(/Z$/);

    const statusFor = async (viewer: string) => (await seatMap(eventId, viewer)).body.find((s: any) => s.seatId === 'B-4-7');
    expect(await statusFor(user)).toEqual({ seatId: 'B-4-7', section: 'B', row: 4, number: 7, status: 'mine' });
    expect((await statusFor(other)).status).toBe('held');
    expect((await me(user)).body.activeHold).toMatchObject({ holdId: created.body.holdId, fromWaitlist: false });
    expect((await me(other)).body).toEqual({ activeHold: null, bookings: [], waitlist: [] });
  });

  it('is all or nothing and lists every unavailable seat', async () => {
    await mustHold(eventId, newUser('first'), ['A-1-1', 'A-1-2']);
    const user = newUser('second');
    const response = await hold(eventId, user, ['A-1-3', 'A-1-2', 'A-1-1']);
    expect(codeOf(response)).toEqual([409, 'SEAT_UNAVAILABLE']);
    expect(response.body.error.unavailable).toEqual(['A-1-1', 'A-1-2']);
    expect(response.body.unavailable).toEqual(['A-1-1', 'A-1-2']); // the contract does not say where, so both
    expect(await rows(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'A-1-3'`, [eventId])).toEqual([{ state: 'free' }]);
  });

  it('allows one active hold per user, even for simultaneous requests', async () => {
    const user = newUser('two');
    const responses = await Promise.all(['A-2-1', 'A-2-2', 'A-2-3', 'A-2-4'].map((seat) => hold(eventId, user, [seat])));
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(responses.filter((r) => r.body.error?.code === 'ACTIVE_HOLD_EXISTS')).toHaveLength(3);
  });

  it('lets a user hold again when their own hold is overdue but not yet processed', async () => {
    const user = newUser('overdue');
    const old = await mustHold(eventId, user, ['A-3-1']);
    const unlock = await lockEvent(eventId); // keeps the worker out until the new request is queued
    await expireIn(old, 20);
    const pending = hold(eventId, user, ['A-3-2']);
    await sleep(150);
    await unlock();
    expect((await pending).status).toBe(201);
    expect(await rows('SELECT status FROM holds WHERE id = $1', [old])).toEqual([{ status: 'expired' }]);
  });

  it('releases an overdue own hold even when the same request then gets 409 SEAT_UNAVAILABLE', async () => {
    const user = newUser('overdue-taken');
    await mustHold(eventId, newUser('taker'), ['A-3-3']);
    const old = await mustHold(eventId, user, ['A-3-4']);
    const unlock = await lockEvent(eventId); // keeps the worker out until the new request is queued
    await expireIn(old, 20);
    const pending = hold(eventId, user, ['A-3-3']);
    await sleep(150);
    await unlock();
    expect(codeOf(await pending)).toEqual([409, 'SEAT_UNAVAILABLE']);
    expect(await rows('SELECT status FROM holds WHERE id = $1', [old])).toEqual([{ status: 'expired' }]);
    expect(await rows(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'A-3-4'`, [eventId])).toEqual([{ state: 'free' }]);
  });

  it.each([
    ['no seats', { seatIds: [] }], ['seven seats', { seatIds: [1, 2, 3, 4, 5, 6, 7].map((n) => `E-1-${n}`) }],
    ['duplicates', { seatIds: ['E-1-1', 'E-1-1'] }], ['unknown seat', { seatIds: ['F-1-1'] }], ['row 11', { seatIds: ['A-11-1'] }],
    ['leading zero', { seatIds: ['A-01-1'] }], ['wrong type', { seatIds: 'A-1-1' }], ['missing field', {}], ['null', null],
  ])('rejects %s', async (_name, body) => {
    expect(codeOf(await request('POST', `/events/${eventId}/holds`, { user: newUser('bad'), body }))).toEqual([400, 'INVALID_REQUEST']);
  });

  it('unknown event is 404', async () => {
    expect(codeOf(await hold('no-such-event', newUser('x'), ['A-1-1']))).toEqual([404, 'EVENT_NOT_FOUND']);
  });
});

describe('confirming and cancelling', () => {
  it('confirm books the seats for good', async () => {
    const user = newUser('c');
    const holdId = await mustHold(eventId, user, ['C-1-1', 'C-1-2']);
    const response = await confirm(holdId, user);
    expect([response.status, response.body]).toEqual([200, { bookingId: expect.any(String), seatIds: ['C-1-1', 'C-1-2'] }]);
    expect(codeOf(await confirm(holdId, user))).toEqual([409, 'HOLD_NOT_ACTIVE']);
    expect(codeOf(await cancel(holdId, user))).toEqual([409, 'HOLD_NOT_ACTIVE']);
    expect((await seatMap(eventId, user)).body.find((s: any) => s.seatId === 'C-1-1').status).toBe('booked');
    expect((await me(user)).body.bookings).toMatchObject([{ bookingId: response.body.bookingId, seatIds: ['C-1-1', 'C-1-2'] }]);
  });

  it('cancel releases at once, returns an empty 204, and the hold can no longer be confirmed', async () => {
    const user = newUser('d');
    const holdId = await mustHold(eventId, user, ['C-2-1']);
    const response = await cancel(holdId, user);
    expect([response.status, response.text]).toEqual([204, '']);
    expect(codeOf(await confirm(holdId, user))).toEqual([409, 'HOLD_NOT_ACTIVE']);
  });

  it('simultaneous confirm and cancel: exactly one wins', async () => {
    for (let i = 1; i <= 10; i++) {
      const user = newUser('cc');
      const holdId = await mustHold(eventId, user, [`D-${i}-1`]);
      const [confirmed, cancelled] = await Promise.all([confirm(holdId, user), cancel(holdId, user)]);
      expect([[200, 409], [409, 204]]).toContainEqual([confirmed.status, cancelled.status]);
    }
  });

  it("someone else's, unknown and malformed hold ids are all the same 404", async () => {
    const holdId = await mustHold(eventId, newUser('owner'), ['C-3-1']);
    for (const id of [holdId, randomUUID(), 'not-a-uuid']) {
      expect(codeOf(await confirm(id, newUser('thief')))).toEqual([404, 'HOLD_NOT_FOUND']);
      expect(codeOf(await cancel(id, newUser('thief')))).toEqual([404, 'HOLD_NOT_FOUND']);
    }
  });
});

describe('identity', () => {
  it.each([['missing', undefined], ['blank', '   '], ['51 characters', 'x'.repeat(51)]])('%s X-User-Id is 400', async (_name, user) => {
    expect(codeOf(await request('GET', '/me', { user }))).toEqual([400, 'INVALID_REQUEST']);
  });

  it('accepts 50 Arabic characters and treats them as one user on every endpoint', async () => {
    const user = `${'سلمى'.repeat(10)}${randomUUID().slice(0, 10)}`;
    expect([...user]).toHaveLength(50);
    const holdId = await mustHold(eventId, user, ['C-4-1']);
    expect((await me(user)).body.activeHold.holdId).toBe(holdId);
    expect(await rows('SELECT user_id FROM holds WHERE id = $1', [holdId])).toEqual([{ user_id: user }]);
  });

  it('names sent as latin1 bytes stay different people', async () => {
    const suffix = randomUUID().slice(0, 8);
    const raw = (name: string) => request('POST', `/events/${eventId}/waitlist`, {
      headers: { 'X-User-Id': `${name}-${suffix}` }, body: { section: 'E', count: 1 } });
    expect((await raw('José')).status).toBe(201);
    expect((await raw('Josè')).status).toBe(201);
    expect((await raw('José')).status).toBe(409);
  });

  it.each([['with', newUser('health')], ['without', undefined]])('health reports both connections %s a user', async (_name, user) => {
    const health = await request('GET', '/health', { user });
    expect([health.status, health.body]).toMatchObject([200, { status: 'ok', database: 'up', redis: 'up' }]);
  });
});
