import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { env } from '../support/env.js';

/** Sends the text as it is (a client library would refuse TRACE or a transfer coding) and parses the reply. */
async function raw(head: string, body = ''): Promise<{ status: number; headers: string; body: string }> {
  const { hostname, port } = new URL(env.gatewayUrl);
  const socket = net.connect(Number(port), hostname);
  const chunks: Buffer[] = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  await new Promise<void>((resolve, reject) => {
    socket.on('error', reject);
    socket.on('close', () => resolve());
    socket.write(`${head}\r\nHost: test\r\nConnection: close\r\n\r\n${body}`);
  });
  const text = Buffer.concat(chunks).toString('utf8');
  const [headers = '', ...rest] = text.split('\r\n\r\n');
  return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(headers)?.[1]), headers, body: rest.join('\r\n\r\n') };
}

/** Whatever answers, Nginx or the API, the body is the one error shape of SPEC section 6. */
function expectJsonError(answer: { status: number; headers: string; body: string }, status: number): void {
  expect(answer.status).toBe(status);
  expect(answer.headers.toLowerCase()).toContain('content-type: application/json');
  const body = JSON.parse(answer.body) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(Object.keys(body.error).sort()).toEqual(['code', 'message']);
  expect(body.error.code).toBe('INVALID_REQUEST');
}

describe('requests that Nginx or Node refuse before the API sees a route (SPEC section 6)', () => {
  const path = '/events/summer-concert-2027';

  it('TRACE is a JSON 405, not the Nginx HTML page', async () => {
    expectJsonError(await raw(`TRACE ${path} HTTP/1.1\r\nX-User-Id: u1`), 405);
  });

  it('an unknown method is a JSON 405, not an empty 400 from Node', async () => {
    expectJsonError(await raw(`FOO ${path} HTTP/1.1\r\nX-User-Id: u1`), 405);
  });

  it('a transfer coding Nginx does not implement is a JSON 501', async () => {
    const answer = await raw(
      `POST ${path}/holds HTTP/1.1\r\nX-User-Id: u1\r\nContent-Type: application/json\r\nTransfer-Encoding: gzip`,
      '{}',
    );
    expectJsonError(answer, 501);
  });

  it('an HTTP version Nginx does not speak is a JSON 505, not the Nginx HTML page', async () => {
    expectJsonError(await raw('GET /health HTTP/2.0'), 505);
  });

  it('a control character in a header value is a JSON 400, not the empty 400 of Node', async () => {
    expectJsonError(await raw(`GET /me HTTP/1.1\r\nX-User-Id: a\x01b`), 400);
  });

  it('the methods the API uses still reach it', async () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const answer = await raw(`${method} ${path} HTTP/1.1\r\nX-User-Id: u1`);
      expect(answer.headers.toLowerCase(), method).toContain('x-instance-id: api-');
    }
  });
});
