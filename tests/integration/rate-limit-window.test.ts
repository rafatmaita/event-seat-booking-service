import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { hold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations } from '../support/db.js';
import { env } from '../support/env.js';

let eventId: string;
const redis = new Redis(env.redisUrl);
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  redis.disconnect();
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

/** Moves every slot of the user back in time, as if the wait had passed. Scores are milliseconds. */
async function passTheWait(user: string): Promise<void> {
  const key = `rate:hold:${user}`;
  const entries = await redis.zrange(key, 0, -1, 'WITHSCORES');
  expect(entries.length).toBeGreaterThan(0);
  for (let i = 0; i < entries.length; i += 2) await redis.zadd(key, Number(entries[i + 1]) - 61_000, entries[i]!);
}

/** An empty seat list is refused with 400, but it still reaches the limiter and uses a slot (SPEC 7.2). */
const useSlot = (user: string, key?: string) => hold(eventId, user, [], key);

it('a slot frees when its minute ends, and a refused request does not use a slot', async () => {
  const user = newUser('rw');
  for (let i = 0; i < 10; i++) expect((await useSlot(user)).status).toBe(400);
  for (let i = 0; i < 3; i++) expect((await useSlot(user)).status).toBe(429);

  // The wait below moves every entry back, refused ones included, so the rule is checked here: only the ten
  // requests that passed hold a slot. A script that recorded refusals would leave 13 members (SPEC 7.2).
  expect(await redis.zcard(`rate:hold:${user}`)).toBe(10);

  await passTheWait(user);

  for (let i = 0; i < 10; i++) expect((await useSlot(user)).status).toBe(400);
  expect((await useSlot(user)).status).toBe(429);
});

it('a 429 key can be used after the wait', async () => {
  const [user, key] = [newUser('rk'), randomUUID()];
  for (let i = 0; i < 10; i++) await useSlot(user);
  expect((await hold(eventId, user, ['D-1-1'], key)).status).toBe(429);

  await passTheWait(user);

  expect((await hold(eventId, user, ['D-1-1'], key)).status).toBe(201);
});
