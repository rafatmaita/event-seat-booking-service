import { afterAll, beforeAll, expect, it } from 'vitest';
import { cancel, hold, me, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations } from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(() => dropTestEvent(eventId));

it('T4: 15 hold requests from one user across both instances; 10 accepted, 5 get 429', async () => {
  const user = newUser('t4');
  const started = Date.now();
  const responses = [];
  for (let i = 1; i <= 15; i++) {
    const response = await hold(eventId, user, [`A-1-${((i - 1) % 10) + 1}`]);
    responses.push(response);
    // Cancel so that rule R2 (one active hold) does not hide the limiter's decision.
    if (response.status === 201) expect((await cancel(response.body.holdId, user)).status).toBe(204);
    // The proxy alternates between two instances. Hold + cancel is an even number of requests, which would
    // send every hold to the same instance, so add a third one.
    await me(user);
  }
  expect(Date.now() - started).toBeLessThan(50_000);

  expect(responses.map((r) => r.status)).toEqual([...Array(10).fill(201), ...Array(5).fill(429)]);
  expect(new Set(responses.slice(0, 10).map((r) => r.instance)).size).toBe(2);
  for (const limited of responses.slice(10)) {
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.headers.get('retry-after')).toMatch(/^[1-9]\d?$/);
    expect(Number(limited.headers.get('retry-after'))).toBeLessThanOrEqual(60);
  }
  await expectNoViolations(eventId);
});

it('T4 in parallel: 15 simultaneous requests still let exactly 10 through', async () => {
  const user = newUser('t4p');
  const responses = await Promise.all(Array.from({ length: 15 }, (_, i) => hold(eventId, user, [`B-${(i % 10) + 1}-1`])));
  expect(responses.filter((r) => r.status === 429)).toHaveLength(5);
  // One hold succeeds; the other nine passed the limiter and were then refused by rule R2.
  expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
  expect(responses.filter((r) => r.body.error?.code === 'ACTIVE_HOLD_EXISTS')).toHaveLength(9);
});

it('the limit belongs to one user', async () => {
  expect((await hold(eventId, newUser('other'), ['C-1-1'])).status).toBe(201);
});
