import { Writable } from 'node:stream';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createHttpLogger } from '../../apps/api/src/logging.js';
import { ErrorFilter } from '../../apps/api/src/http/error.filter.js';

/** Runs one request through the logger the API uses and returns what it wrote. */
async function logOneRequest(headers: Record<string, string>, body: string, path = '/events/e1/holds?token=q-secret') {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });
  const logger = createHttpLogger({ level: 'info', instanceId: 'api-test', stream, requestId: () => 'req-123' });
  const server = createServer((req, res) => {
    logger(req, res);
    req.resume();
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body });
    await response.text();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    server.close();
  }
  return lines.join('');
}

describe('the request logger', () => {
  it('writes the request id and leaves out the user, the key, the body, other headers and the query', async () => {
    const text = await logOneRequest(
      {
        'X-User-Id': 'alice-the-user',
        'Idempotency-Key': 'key-abc-123',
        Authorization: 'Bearer top-secret',
        Cookie: 'session=cookie-secret',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ seatIds: ['body-secret'] }),
    );
    expect(text).toContain('req-123');
    expect(text).toContain('/events/e1/holds');
    for (const secret of ['alice-the-user', 'key-abc-123', 'top-secret', 'cookie-secret', 'body-secret', 'q-secret']) {
      expect(text).not.toContain(secret);
    }
  });

  it('writes one line for one request', async () => {
    const text = await logOneRequest({ 'Content-Type': 'application/json' }, '{}');
    expect(text.trim().split('\n')).toHaveLength(1);
  });
});

describe('what the request logger writes for a failed request', () => {
  /** Runs one request through the real logger and the real error filter; `leaves` closes the client first. */
  async function failWith(failure: unknown, leaves: boolean) {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString('utf8'));
        done();
      },
    });
    const logger = createHttpLogger({ level: 'info', instanceId: 'api-test', stream, requestId: () => 'req-9' });
    const filter = new ErrorFilter();
    let finished!: () => void;
    const handled = new Promise<void>((resolve) => (finished = resolve));
    const server = createServer((req, res) => {
      logger(req, res);
      // The three Express methods that sendError uses.
      const express = res as unknown as Record<string, unknown>;
      express.status = (code: number) => ((res.statusCode = code), res);
      express.set = (name: string, value: string) => res.setHeader(name, value);
      express.json = (body: unknown) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(body));
      const throwIt = () => {
        const host = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) };
        filter.catch(failure, host as never);
        finished();
      };
      // The handler fails after the client left (or at once).
      if (leaves) res.on('close', () => setTimeout(throwIt, 20));
      else throwIt();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      if (leaves) {
        const controller = new AbortController();
        const pending = fetch(`http://127.0.0.1:${port}/x`, { signal: controller.signal }).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 50));
        controller.abort();
        await pending;
      } else {
        await (await fetch(`http://127.0.0.1:${port}/x`)).text();
      }
      await handled;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      server.close();
    }
    return lines
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, any>);
  }
  const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
  const wrappedDeadlock = Object.assign(new Error('raw query failed'), { code: 'P2010', cause: deadlock });
  const lockTimeout = Object.assign(new Error('lock timeout'), { code: '55P03' });

  const ERROR = 50;
  const WARN = 40;
  it.each([
    { name: 'a deadlock', failure: deadlock, status: 503, level: ERROR },
    { name: 'a deadlock wrapped by Prisma (P2010)', failure: wrappedDeadlock, status: 503, level: ERROR },
    { name: 'a lock timeout', failure: lockTimeout, status: 503, level: WARN },
    { name: 'an unexpected error', failure: new TypeError('bug'), status: 500, level: ERROR },
  ])('$name gives status $status and one line at level $level', async ({ failure, status, level }) => {
    const lines = await failWith(failure, false);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.res.statusCode).toBe(status);
    expect(lines[0]!.level).toBe(level);
    expect(lines[0]!.err.type).toBeTypeOf('string');
  });

  it.each([
    ['a deadlock', deadlock, ERROR],
    ['an unexpected error', new TypeError('bug'), ERROR],
    ['a lock timeout', lockTimeout, WARN],
  ])(
    '%s is still logged at its level when the client left before the handler failed',
    async (_name, failure, level) => {
      const lines = await failWith(failure, true);
      const failureLines = lines.filter((line) => line.err !== undefined);
      expect(failureLines).toHaveLength(1);
      expect(failureLines[0]!.level).toBe(level);
      expect(failureLines[0]!.req.id).toBe('req-9');
    },
  );

  it.each([
    ['a lock timeout', lockTimeout, 503],
    ['an unexpected error', new TypeError('bug'), 500],
  ])('the late line of %s carries the status the client would have got', async (_name, failure, status) => {
    const lines = await failWith(failure, true);
    const late = lines.filter((line) => line.err !== undefined);
    expect(late).toHaveLength(1);
    expect(late[0]!.res.statusCode).toBe(status);
  });
});
