import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hold, newUser } from '../support/api.js';
import { env } from '../support/env.js';
import { createTestEvent, dropTestEvent, expectNoViolations, expireIn, lockEvent, rows } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});
const records = (user: string) => rows('SELECT key FROM idempotency_records WHERE user_id = $1', [user]);
const holdsOf = (user: string) => rows('SELECT id FROM holds WHERE event_id = $1 AND user_id = $2', [eventId, user]);

describe('idempotency rules (SPEC 7.1)', () => {
  it('a key is usable again after 24 hours', async () => {
    const [user, key] = [newUser('ik-old'), randomUUID()];
    const first = await hold(eventId, user, ['A-1-1'], key);
    expect(first.status).toBe(201);
    await expireIn(first.body.holdId, 0); // a new hold releases an overdue one itself; cancel comes in D04
    await rows(
      `UPDATE idempotency_records SET created_at = created_at - interval '24 hours', expires_at = expires_at - interval '24 hours'
        WHERE user_id = $1 AND key = $2`,
      [user, key],
    );
    const again = await hold(eventId, user, ['A-1-1'], key);
    expect(again.status).toBe(201);
    expect(again.body.holdId).not.toBe(first.body.holdId);
    expect(await records(user)).toHaveLength(1);
  });

  it.each([
    ['256 characters', 'k'.repeat(256), 'A-2-1'],
    ['a character outside printable ASCII', 'caf\u00e9', 'A-2-2'],
  ])('a malformed key (%s) is 400 and nothing is stored', async (_name, key, seat) => {
    const user = newUser('ik-bad');
    const response = await hold(eventId, user, [seat], key);
    expect([response.status, response.body.error.code]).toEqual([400, 'INVALID_REQUEST']);
    expect(await records(user)).toEqual([]);
    expect(await holdsOf(user)).toEqual([]);
  });

  it('two users can use the same key', async () => {
    const key = randomUUID();
    const [first, second] = [newUser('ik-u1'), newUser('ik-u2')];
    const a = await hold(eventId, first, ['A-3-1'], key);
    const b = await hold(eventId, second, ['A-3-2'], key);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.holdId).not.toBe(b.body.holdId);
  });

  it('a server error is not stored', async () => {
    const [user, key] = [newUser('ik-503'), randomUUID()];
    const unlock = await lockEvent(eventId);
    let failed;
    try {
      failed = await hold(eventId, user, ['A-4-1'], key); // waits for the 10 s lock timeout
    } finally {
      await unlock();
    }
    expect([failed.status, failed.body.error.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
    expect(await records(user)).toEqual([]);
    expect((await hold(eventId, user, ['A-4-1'], key)).status).toBe(201);
  });

  it('a body that is not JSON is 400 and nothing is stored', async () => {
    const [user, key] = [newUser('ik-json'), randomUUID()];
    const response = await fetch(`${env.gatewayUrl}/events/${eventId}/holds`, {
      method: 'POST',
      headers: { 'X-User-Id': user, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      body: '{"seatIds": [',
    });
    expect(response.status).toBe(400);
    expect(await records(user)).toEqual([]);
  });
});
