const SAFE_TOKEN = /^[\w.-]{1,64}$/;
// amqplib reports a broker that refuses the handshake (wrong user, password or vhost) as a plain Error without a code,
// only the message says "403 (ACCESS-REFUSED)". Just those two tokens are taken from it, never the rest of the text.
const HANDSHAKE_REFUSED = /^Handshake terminated by server: (\d{3}) \(([A-Z-]{1,40})\)/;

/**
 * What a log line may say about an error: its class and a short code, never the message (it can quote a URL).
 * The code is a system code such as ECONNREFUSED, the numeric AMQP reply code of a closed connection, or, for a
 * refused handshake, the reply code and its name (for example 403 and ACCESS-REFUSED).
 */
export function describeError(error: unknown): { errorClass: string; code?: string | number; reason?: string } {
  if (!(error instanceof Error)) return { errorClass: 'non-error' };
  const code = (error as { code?: unknown }).code;
  const safeCode = (typeof code === 'string' && SAFE_TOKEN.test(code)) || Number.isSafeInteger(code);
  const errorClass = SAFE_TOKEN.test(error.name) ? error.name : 'Error';
  if (safeCode) return { errorClass, code: code as string | number };
  const refused = HANDSHAKE_REFUSED.exec(error.message);
  if (refused) return { errorClass, code: Number(refused[1]), reason: refused[2] };
  return { errorClass };
}
