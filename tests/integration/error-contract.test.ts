import { execFile } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../packages/contracts/src/errors.js';
import { newUser, request } from '../support/api.js';
import type { ApiResponse } from '../support/api.js';
import { createTestEvent, dropTestEvent, expectNoViolations, rows, sleep } from '../support/db.js';
import { env } from '../support/env.js';

const run = promisify(execFile);
let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(async () => {
  await expectNoViolations(eventId);
  await dropTestEvent(eventId);
});

/** The error shape of SPEC section 6, and nothing else in the body. */
function expectError(response: ApiResponse, status: number, code: string): void {
  expect(response.headers.get('content-type')).toMatch(/^application\/json/);
  expect([response.status, response.body?.error?.code]).toEqual([status, code]);
  expect(Object.keys(response.body)).toEqual(['error']);
  expect(Object.keys(response.body.error).sort()).toEqual(['code', 'message']);
  expect(ERROR_CODES).toContain(response.body.error.code);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-request-id')).toBeTruthy();
}

const records = (user: string) => rows('SELECT key FROM idempotency_records WHERE user_id = $1', [user]);
const holdsPath = () => `/events/${eventId}/holds`;
/** `request()` always sends JSON, so bodies that are not valid JSON go through `fetch` here. */
async function rawPost(path: string, user: string, headers: Record<string, string>, body: string): Promise<ApiResponse> {
  const response = await fetch(env.gatewayUrl + path, {
    method: 'POST',
    headers: { 'X-User-Id': user, ...headers },
    body,
  });
  const text = await response.text();
  const isJson = response.headers.get('content-type')?.includes('json') ?? false;
  return { status: response.status, text, body: isJson && text ? JSON.parse(text) : undefined, headers: response.headers, instance: response.headers.get('x-instance-id') };
}

/** A request line sent as written: `fetch` would clean up the path, and these tests need the dirty one. */
function rawGet(path: string): Promise<ApiResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(env.gatewayUrl);
    const req = httpRequest({ host: url.hostname, port: url.port, path, method: 'GET', headers: { 'X-User-Id': 'raw' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) if (typeof value === 'string') headers.set(name, value);
        const json = headers.get('content-type')?.includes('json') ?? false;
        resolve({ status: res.statusCode ?? 0, text, body: json && text ? JSON.parse(text) : undefined, headers, instance: headers.get('x-instance-id') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('a body that is not JSON, or too large', () => {
  it('broken JSON is 400 INVALID_REQUEST, and with a key nothing is stored', async () => {
    const user = newUser('broken');
    const response = await rawPost(holdsPath(), user, { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, '{"seatIds":[');
    expectError(response, 400, 'INVALID_REQUEST');
    expect(response.headers.get('x-instance-id')).toBeTruthy();
    expect(await records(user)).toEqual([]);
  });

  it.each([
    ['text/plain', 'seatIds=A-1-1'],
    ['application/x-www-form-urlencoded', 'seatIds=A-1-1'],
    ['application/json; charset=utf-16', '{"seatIds":["A-1-1"]}'],
  ])('a %s body is 400 INVALID_REQUEST (SPEC defines no 415), with or without a key, and nothing is stored', async (type, body) => {
    const user = newUser('ctype');
    expectError(await rawPost(holdsPath(), user, { 'Content-Type': type }, body), 400, 'INVALID_REQUEST');
    expectError(await rawPost(holdsPath(), user, { 'Content-Type': type, 'Idempotency-Key': randomUUID() }, body), 400, 'INVALID_REQUEST');
    expect(await records(user)).toEqual([]);
  });

  it('a body just under 16 KB is still read', async () => {
    const body = JSON.stringify({ seatIds: ['A-1-1'], pad: 'x'.repeat(16 * 1024 - 40) });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(16 * 1024);
    const response = await rawPost(holdsPath(), newUser('edge'), { 'Content-Type': 'application/json' }, body);
    expect(response.status).toBe(201); // unknown fields are ignored (SPEC section 6)
  });

  it('a 17 KB body is 413 PAYLOAD_TOO_LARGE from the application, and with a key nothing is stored', async () => {
    const user = newUser('big');
    const body = JSON.stringify({ seatIds: ['A-1-1'], pad: 'x'.repeat(17 * 1024) });
    const response = await rawPost(holdsPath(), user, { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body);
    expectError(response, 413, 'PAYLOAD_TOO_LARGE');
    expect(response.headers.get('x-instance-id')).toBeTruthy();
    expect(await records(user)).toEqual([]);
  });

  it('a 2 MB body is 413 PAYLOAD_TOO_LARGE from Nginx in JSON, without an instance id', async () => {
    const body = JSON.stringify({ seatIds: ['A-1-1'], pad: 'x'.repeat(2 * 1024 * 1024) });
    const response = await rawPost(holdsPath(), newUser('huge'), { 'Content-Type': 'application/json' }, body);
    expectError(response, 413, 'PAYLOAD_TOO_LARGE');
    expect(response.headers.get('x-instance-id')).toBeNull();
  });
});

describe('unknown things', () => {
  it('an unknown path is 404 in the standard shape', async () => {
    expectError(await request('GET', '/no/such/path', { user: newUser('path') }), 404, 'INVALID_REQUEST');
  });

  it.each([['', 'event'], ['/seats', 'seat map']])('an unknown event on GET /events/:id%s is 404 EVENT_NOT_FOUND (%s)', async (suffix) => {
    expectError(await request('GET', `/events/no-such-event${suffix}`, { user: newUser('event') }), 404, 'EVENT_NOT_FOUND');
  });

  it.each([['%00', '/events/a%00b'], ['a broken percent escape', '/events/%ZZ']])(
    'a path with %s gets JSON, not an HTML page',
    async (_name, path) => {
      const response = await rawGet(path);
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      expect([response.status, response.body?.error?.code]).toEqual([400, 'INVALID_REQUEST']);
      expect(Object.keys(response.body.error).sort()).toEqual(['code', 'message']);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-request-id')).toBeTruthy();
    },
  );
});

describe('requests the gateway refuses itself', () => {
  const expectGatewayJson = (response: ApiResponse, status: number): void => {
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect([response.status, response.body?.error?.code]).toEqual([status, 'INVALID_REQUEST']);
    expect(Object.keys(response.body.error).sort()).toEqual(['code', 'message']);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
  };

  it('an X-User-Id of 9,000 characters is a JSON 400, not the Nginx HTML page', async () => {
    const response = await request('GET', '/me', { headers: { 'X-User-Id': 'u'.repeat(9000) } });
    expectGatewayJson(response, 400);
  });

  it('an Idempotency-Key of 40,000 characters is a JSON 400, not the Nginx HTML page', async () => {
    const response = await request('POST', `/holds/${randomUUID()}/confirm`, { user: newUser('bigkey'), key: 'k'.repeat(40_000) });
    expectGatewayJson(response, 400);
  });

  it('headers that each fit one Nginx buffer but together pass Node\'s 16 KB are a JSON 400, not an empty 431 from Node', async () => {
    const big = 'a'.repeat(7000);
    const response = await request('GET', '/me', {
      user: newUser('hdr'),
      headers: { 'X-A': big, 'X-B': big, 'X-C': big },
    });
    expectGatewayJson(response, 400);
  });

  it('the internal error location is not reachable from outside: a JSON 404', async () => {
    expectGatewayJson(await request('GET', '/_bad_request', { user: newUser('internal') }), 404);
  });
});

describe('headers', () => {
  it.each([
    ['a success', () => request('GET', '/me', { user: newUser('h1') })],
    ['a 400', () => request('GET', '/me', {})],
    ['a 404', () => request('GET', '/nowhere', { user: newUser('h3') })],
    ['an event 404', () => request('GET', '/events/none', { user: newUser('h4') })],
    ['a 204', () => request('DELETE', `/waitlist/${randomUUID()}`, { user: newUser('h5') })],
    ['a health check', () => request('GET', '/health')],
  ])('%s carries X-Request-Id, X-Instance-Id and no-store', async (_name, send) => {
    const response = await send();
    expect(response.headers.get('x-request-id')).toMatch(/^[\w-]{1,128}$/);
    expect(response.headers.get('x-instance-id')).toMatch(/^api-[12]$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('logs and correlation', () => {
  const logLines = async (needle: string): Promise<string[]> => {
    // The logger writes synchronously, so a line is in the container log within a moment.
    await sleep(500);
    const { stdout } = await run('docker', ['compose', 'logs', 'api-1', 'api-2', '--no-log-prefix', '--since', '2m'], { maxBuffer: 64 * 1024 * 1024 });
    return stdout.split('\n').filter((line) => line.includes(needle));
  };

  it('a rejected 400 leaves exactly one log line, with the request id and none of the user data', async () => {
    const secret = `secret-${randomUUID()}`;
    const cases: Array<[string, () => Promise<ApiResponse>]> = [
      ['a bad user id', () => request('POST', holdsPath(), { headers: { 'X-User-Id': `${secret}${'x'.repeat(50)}` }, key: `key-${secret}`, body: { seatIds: [secret] } })],
      ['broken JSON', () => rawPost(holdsPath(), newUser(secret), { 'Content-Type': 'application/json', 'Idempotency-Key': `key-${secret}` }, `{"${secret}":[`)],
      ['a bad key', () => request('POST', holdsPath(), { user: newUser(secret), key: `é-${secret}`, body: { seatIds: ['A-1-1'] } })],
    ];
    for (const [name, send] of cases) {
      const response = await send();
      expect(response.status, name).toBe(400);
      const id = response.headers.get('x-request-id')!;
      const lines = await logLines(id);
      expect(lines, name).toHaveLength(1);
      expect(lines[0], name).not.toContain(secret);
    }
    expect((await logLines(secret)).length).toBe(0);
  });

  it('the work a hold creates carries the request id of the call that made it', async () => {
    const user = newUser('corr');
    const response = await request('POST', holdsPath(), { user, body: { seatIds: ['B-1-1'] } });
    expect(response.status).toBe(201);
    const [work] = await rows('SELECT correlation_id FROM outbox WHERE work_key = $1', [`hold.expire:${response.body.holdId}`]);
    expect(work.correlation_id).toBe(response.headers.get('x-request-id'));
  });
});

describe('API documentation', () => {
  const specPaths = [
    '/events/{eventId}',
    '/events/{eventId}/seats',
    '/events/{eventId}/holds',
    '/holds/{holdId}/confirm',
    '/holds/{holdId}',
    '/events/{eventId}/waitlist',
    '/waitlist/{entryId}',
    '/me',
    '/health',
  ];

  it('GET /docs answers 200 without a user header, from both instances', async () => {
    const seen = new Set<string | null>();
    for (let i = 0; i < 6; i++) {
      const response = await request('GET', '/docs');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/text\/html/);
      seen.add(response.instance);
    }
    expect([...seen].sort()).toEqual(['api-1', 'api-2']);
  });

  /** SPEC section 6, per endpoint: the codes of its own row, plus 400 INVALID_REQUEST, 500 and 503 for any endpoint but /health. */
  const everywhere = ['INVALID_REQUEST', 'INTERNAL_ERROR', 'SERVICE_UNAVAILABLE'];
  const codesByOperation: Array<[string, string, string[]]> = [
    ['get', '/events/{eventId}', ['EVENT_NOT_FOUND', ...everywhere]],
    ['get', '/events/{eventId}/seats', ['EVENT_NOT_FOUND', ...everywhere]],
    [
      'post',
      '/events/{eventId}/holds',
      ['EVENT_NOT_FOUND', 'SEAT_UNAVAILABLE', 'ACTIVE_HOLD_EXISTS', 'PAYLOAD_TOO_LARGE', 'IDEMPOTENCY_KEY_REUSED', 'RATE_LIMITED', ...everywhere],
    ],
    ['post', '/holds/{holdId}/confirm', ['HOLD_NOT_FOUND', 'HOLD_EXPIRED', 'HOLD_NOT_ACTIVE', 'IDEMPOTENCY_KEY_REUSED', ...everywhere]],
    ['delete', '/holds/{holdId}', ['HOLD_NOT_FOUND', 'HOLD_NOT_ACTIVE', ...everywhere]],
    ['post', '/events/{eventId}/waitlist', ['EVENT_NOT_FOUND', 'ALREADY_ON_WAITLIST', 'PAYLOAD_TOO_LARGE', ...everywhere]],
    ['delete', '/waitlist/{entryId}', ['WAITLIST_ENTRY_NOT_FOUND', ...everywhere]],
    ['get', '/me', everywhere],
    ['get', '/health', []],
  ];

  it('the JSON document is OpenAPI 3.1, which the nullable fields need', async () => {
    const response = await request('GET', '/docs-json');
    expect(response.status).toBe(200);
    expect(response.body.openapi).toMatch(/^3\.1\./);
    const { WaitlistEntry, Me } = response.body.components.schemas;
    expect(WaitlistEntry.properties.position.type).toEqual(['integer', 'null']);
    expect(Me.properties.activeHold.oneOf).toContainEqual({ type: 'null' });
  });

  it('the JSON document lists every path of SPEC section 6', async () => {
    const response = await request('GET', '/docs-json');
    expect(response.status).toBe(200);
    expect(Object.keys(response.body.paths).sort()).toEqual([...specPaths].sort());
    expect(codesByOperation.map(([, path]) => path).sort()).toEqual([...specPaths].sort());
  });

  it.each(codesByOperation)('%s %s documents exactly the error codes of SPEC section 6', async (method, path, expected) => {
    const response = await request('GET', '/docs-json');
    const operation = response.body.paths[path][method];
    const documented: string[] = [];
    for (const [status, answer] of Object.entries<any>(operation.responses)) {
      if (Number(status) < 400) continue;
      const match = /^Error code: (.+)$/.exec(answer.description);
      expect(match, `${status} description`).not.toBeNull();
      documented.push(...(match?.[1] ?? '').split(', '));
    }
    expect(documented.sort()).toEqual([...expected].sort());
  });

  it('the UI assets load without a user header', async () => {
    const response = await request('GET', '/docs/swagger-ui-bundle.js');
    expect(response.status).toBe(200);
  });
});
