import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hold, newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, lockEvent } from '../support/db.js';
import { apiLinesOf } from '../support/logs.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

describe('a 5xx is logged once', () => {
  it('a 503 from the lock timeout is one line, with the status and the error class but no user data', async () => {
    const user = newUser('logonce');
    const unlock = await lockEvent(eventId);
    let response;
    try {
      response = await hold(eventId, user, ['A-1-1'], `key-${user}`);
    } finally {
      await unlock();
    }
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('SERVICE_UNAVAILABLE');

    const lines = await apiLinesOf(response.headers.get('x-request-id')!);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]!) as { res?: { statusCode: number }; err?: { type?: string; code?: string } };
    expect(line.res?.statusCode).toBe(503);
    expect(line.err?.type).toBeTypeOf('string'); // what failed, so one line is enough to start looking
    expect(lines[0]).not.toContain(user);
    expect(lines[0]).not.toContain(`key-${user}`);
  }, 40_000);
});
