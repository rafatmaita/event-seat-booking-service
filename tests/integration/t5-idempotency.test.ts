import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancel, confirm, hold, mustHold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(() => dropTestEvent(eventId));
const holdsOf = (user: string) => rows('SELECT id FROM holds WHERE event_id = $1 AND user_id = $2', [eventId, user]);

describe('T5: the same key returns the same response', () => {
  it('sent twice: one hold, identical responses', async () => {
    const [user, key] = [newUser('t5'), randomUUID()];
    const first = await hold(eventId, user, ['A-1-1', 'A-1-2'], key);
    const second = await hold(eventId, user, ['A-1-1', 'A-1-2'], key);
    expect(first.status).toBe(201);
    expect([second.status, second.text]).toEqual([first.status, first.text]);
    expect(await holdsOf(user)).toHaveLength(1);
  });

  it('sent 8 times in parallel: one hold, identical responses', async () => {
    const [user, key] = [newUser('t5p'), randomUUID()];
    const all = await Promise.all(Array.from({ length: 8 }, () => hold(eventId, user, ['A-2-1'], key)));
    expect(all[0]!.status).toBe(201);
    expect(new Set(all.map((r) => `${r.status} ${r.text}`)).size).toBe(1);
    expect(await holdsOf(user)).toHaveLength(1);
  });

  it('different seats with the same key: 422, and the original still replays', async () => {
    const [user, key] = [newUser('t5c'), randomUUID()];
    const first = await hold(eventId, user, ['A-3-1'], key);
    const conflict = await hold(eventId, user, ['A-3-2'], key);
    expect(conflict.status).toBe(422);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await hold(eventId, user, ['A-3-1'], key)).text).toBe(first.text);
  });

  it('a replay changes nothing after the hold was cancelled', async () => {
    const [user, key] = [newUser('t5r'), randomUUID()];
    const first = await hold(eventId, user, ['A-4-1'], key);
    await cancel(first.body.holdId, user);
    const replay = await hold(eventId, user, ['A-4-1'], key);
    expect([replay.status, replay.text]).toEqual([201, first.text]);
    expect(await rows('SELECT state FROM seats WHERE event_id = $1 AND seat_id = $2', [eventId, 'A-4-1'])).toEqual([{ state: 'free' }]);
  });

  it('confirm replays the same booking, even in parallel', async () => {
    const [user, key] = [newUser('t5b'), randomUUID()];
    const holdId = await mustHold(eventId, user, ['A-5-1']);
    const all = await Promise.all(Array.from({ length: 5 }, () => confirm(holdId, user, key)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(all.map((r) => r.text)).size).toBe(1);
    expect(await rows('SELECT id FROM bookings WHERE hold_id = $1', [holdId])).toHaveLength(1);
  });

  it('decision D3: replays are free, and a 429 is not remembered', async () => {
    const [user, key, lateKey] = [newUser('t5d'), randomUUID(), randomUUID()];
    const first = await hold(eventId, user, ['A-6-1'], key); // slot 1
    for (let i = 0; i < 12; i++) expect((await hold(eventId, user, ['A-6-1'], key)).text).toBe(first.text);
    for (let i = 2; i <= 10; i++) expect((await hold(eventId, user, ['A-6-2'])).status).toBe(409); // slots 2 to 10
    expect((await hold(eventId, user, ['A-6-2'], lateKey)).status).toBe(429);
    expect((await hold(eventId, user, ['A-6-1'], key)).text).toBe(first.text); // still replayed while limited
    expect(await rows('SELECT 1 FROM idempotency_records WHERE user_id = $1 AND key = $2', [user, lateKey])).toEqual([]);
  });

  it('parallel copies of one request share one rate limit slot', async () => {
    const [user, key] = [newUser('t5s'), randomUUID()];
    await mustHold(eventId, user, ['A-7-1']); // slot 1
    for (let i = 2; i <= 9; i++) await hold(eventId, user, ['A-7-2']); // slots 2 to 9
    const copies = await Promise.all(Array.from({ length: 6 }, () => hold(eventId, user, ['A-7-2'], key))); // slot 10, once
    expect(copies.map((r) => r.status)).toEqual(Array(6).fill(409));
    expect(new Set(copies.map((r) => r.text)).size).toBe(1);
    expect((await hold(eventId, user, ['A-7-2'])).status).toBe(429);
  });

  it('a validation error is the first response too: it replays, and the key cannot be reused', async () => {
    const [user, key] = [newUser('t5v'), randomUUID()];
    const first = await hold(eventId, user, [], key);
    expect(first.status).toBe(400);
    expect((await hold(eventId, user, [], key)).text).toBe(first.text);
    expect((await hold(eventId, user, ['A-8-1'], key)).status).toBe(422);
  });

  afterAll(() => expectNoViolations(eventId));
});
