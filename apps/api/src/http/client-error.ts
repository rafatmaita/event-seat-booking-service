import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { errorBody } from './api-error.js';

/**
 * Node's HTTP parser refuses some requests before Express exists for them (headers over its limit, a control
 * character in a header value) and answers with an empty 431 or 400. Nginx lets some of these through, because its
 * limits differ. This answers in the standard error shape instead (SPEC section 6). The request was never parsed, so
 * it has no request id of its own and gets a new one.
 */
export function answerClientError(socket: Duplex, instanceId: string): void {
  if (!socket.writable || socket.destroyed) {
    socket.destroy();
    return;
  }
  const body = JSON.stringify(errorBody('INVALID_REQUEST', 'Invalid request'));
  socket.end(
    [
      'HTTP/1.1 400 Bad Request',
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Cache-Control: no-store',
      `X-Instance-Id: ${instanceId}`,
      `X-Request-Id: ${randomUUID()}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n'),
  );
}
