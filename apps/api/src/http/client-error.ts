import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { errorBody } from './api-error.js';

/**
 * True when a response is in flight on this socket and its headers are out. Node's own default handler asks the same
 * (`_httpMessage`, which is not public); the socket's byte count would not do, because Nginx keeps one connection for
 * many requests and the earlier answers on it have been counted.
 */
function answerStarted(socket: Duplex): boolean {
  return (socket as { _httpMessage?: { headersSent?: boolean } })._httpMessage?.headersSent === true;
}

/**
 * Node's HTTP parser refuses some requests before Express exists for them (headers over its limit, a control
 * character in a header value) and answers with an empty 431 or 400. Nginx lets some of these through, because its
 * limits differ. This answers in the standard error shape instead (SPEC section 6). The request was never parsed, so
 * it has no request id of its own and gets a new one. Like Node's own handler, it writes nothing on a socket where
 * an answer has already started (a second status line would corrupt that answer) and closes it instead.
 * `report` is called once with the id, so that the caller can log the one line; it never sees header contents.
 */
export function answerClientError(
  socket: Duplex,
  instanceId: string,
  report: (report: { requestId: string; answered: boolean }) => void = () => {},
): void {
  const requestId = randomUUID();
  if (!socket.writable || socket.destroyed || answerStarted(socket)) {
    socket.destroy();
    report({ requestId, answered: false });
    return;
  }
  report({ requestId, answered: true });
  const body = JSON.stringify(errorBody('INVALID_REQUEST', 'Invalid request'));
  socket.end(
    [
      'HTTP/1.1 400 Bad Request',
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Cache-Control: no-store',
      `X-Instance-Id: ${instanceId}`,
      `X-Request-Id: ${requestId}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n'),
  );
}
