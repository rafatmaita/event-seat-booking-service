import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hold, newUser, request } from '../support/api.js';
import { queueLength } from '../support/broker.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows } from '../support/db.js';
import { pauseServices, restoreServices, stopService, waitForStack } from '../support/services.js';

let eventId: string;
let deadLettersBefore: number;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  try {
    await restoreServices(['api-1', 'api-2', 'gateway']);
    await waitForStack();
  } finally {
    await dropTestEvent(eventId);
  }
});
afterAll(async () => expect(await queueLength('booking.dlq')).toBe(deadLettersBefore));

/** The error shape of SPEC section 6, from Nginx: JSON, with the 503 the client is promised. */
function expectGatewayUnavailable(response: Awaited<ReturnType<typeof request>>): void {
  expect(response.status).toBe(503);
  expect(response.headers.get('content-type')).toMatch(/^application\/json/);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-request-id')).toBeTruthy();
  expect(response.headers.get('x-instance-id')).toBeNull(); // Nginx answered, no instance did
  expect(response.body).toEqual({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable' } });
}

describe('R1 and SPEC 6: an instance is down', () => {
  it('with api-1 stopped, 20 users each hold a different seat: every answer is 201 or 503, at most one hold each; then both instances serve again', async () => {
    await stopService('api-1');
    const users = Array.from({ length: 20 }, () => newUser('one'));
    const seats = users.map((_, index) => `A-${1 + Math.floor(index / 10)}-${1 + (index % 10)}`);
    const answers = await Promise.all(users.map((user, index) => hold(eventId, user, [seats[index]!])));

    for (const answer of answers) {
      expect([201, 503]).toContain(answer.status);
      if (answer.status === 503) expectGatewayUnavailable(answer);
      else expect(answer.instance).toBe('api-2');
    }
    expect(answers.some((answer) => answer.status === 201)).toBe(true);
    const perUser = await rows<{ user_id: string; holds: string }>(
      `SELECT user_id, count(*) AS holds FROM holds WHERE event_id = $1 GROUP BY user_id`,
      [eventId],
    );
    expect(perUser.every((row) => Number(row.holds) <= 1)).toBe(true);
    // A user who got 201 has exactly their seat; one who got 503 has no hold, or one that the answer never reported.
    for (const [index, answer] of answers.entries()) {
      const mine = await rows(`SELECT 1 FROM holds WHERE event_id = $1 AND user_id = $2`, [eventId, users[index]]);
      if (answer.status === 201) expect(mine).toHaveLength(1);
    }

    await restoreServices(['api-1']);
    await waitForStack(); // meets both instance ids again, through the gateway
    await expectNoViolations(eventId);
  }, 120_000);

  it('with both APIs stopped, the gateway answers 503 SERVICE_UNAVAILABLE as JSON, for reads and for holds', async () => {
    await stopService('api-1');
    await stopService('api-2');
    expectGatewayUnavailable(await request('GET', '/health'));
    expectGatewayUnavailable(await request('GET', '/me', { user: newUser('down') }));
    expectGatewayUnavailable(await hold(eventId, newUser('down'), ['A-1-1']));
    expect(await rows(`SELECT 1 FROM holds WHERE event_id = $1`, [eventId])).toEqual([]);
  }, 60_000);

  it('with both APIs paused (they accept the connection and never answer), the gateway answers 503 as JSON after its read timeout', async () => {
    await pauseServices(['api-1', 'api-2']);
    const started = Date.now();
    const answer = await hold(eventId, newUser('frozen'), ['A-1-1']);
    const waitedMs = Date.now() - started;
    console.log(`both APIs paused: the gateway answered after ${waitedMs} ms`);
    expectGatewayUnavailable(answer);
    expect(waitedMs).toBeGreaterThan(15_000); // Nginx waited for the instance: this is its read timeout (20 s), not a refusal
    expect(waitedMs).toBeLessThan(30_000);
    expect(await rows(`SELECT 1 FROM holds WHERE event_id = $1`, [eventId])).toEqual([]);
  }, 90_000);
});
