import { Writable } from 'node:stream';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createHttpLogger } from '../../apps/api/src/logging.js';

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
