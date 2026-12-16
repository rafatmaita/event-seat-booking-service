import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { answerClientError } from '../../apps/api/src/http/client-error.js';

describe('answerClientError: a request Node refuses before any route', () => {
  it('answers the standard JSON 400 with its headers and closes the connection', async () => {
    const socket = new PassThrough();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const ended = new Promise((resolve) => socket.on('end', resolve));
    answerClientError(socket, 'api-9');
    await ended;
    const text = Buffer.concat(chunks).toString('utf8');
    const [head = '', body = ''] = text.split('\r\n\r\n');
    expect(head).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
    expect(head).toContain('Content-Type: application/json');
    expect(head).toContain('Cache-Control: no-store');
    expect(head).toContain('X-Instance-Id: api-9');
    expect(head).toMatch(/X-Request-Id: [\w-]{36}/);
    expect(head).toContain('Connection: close');
    expect(head).toContain(`Content-Length: ${Buffer.byteLength(body)}`);
    expect(JSON.parse(body)).toEqual({ error: { code: 'INVALID_REQUEST', message: 'Invalid request' } });
  });

  it('only destroys a socket that cannot be written to', () => {
    const socket = new PassThrough();
    socket.destroy();
    expect(() => answerClientError(socket, 'api-9')).not.toThrow();
    expect(socket.destroyed).toBe(true);
  });
});
