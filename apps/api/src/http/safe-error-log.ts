import { RateLimiterUnavailable } from '../rate-limit/rate-limiter-unavailable.js';

const SAFE_TOKEN = /^[\w.-]{1,64}$/;

/**
 * The same safe parts as an object, for the request's own log line. A failure is described there once, together with
 * its status and time, instead of by a second line from the place that caught it.
 */
export function errorFields(exception: unknown): { type: string; code?: string; detail?: string; frames: string[] } {
  const [head = 'Error', ...frames] = describeUnexpectedError(exception).split('\n');
  const [type = 'Error', code] = head.split(' code=');
  // `detail` is copied only from the limiter's own error, whose text is made safe by describeRedisFailure. On a raw
  // pg error it is the "Key (user_id)=(alice) already exists" line, which names users and keys.
  const detail = exception instanceof RateLimiterUnavailable ? exception.detail : undefined;
  return {
    type,
    ...(code === undefined ? {} : { code }),
    ...(typeof detail === 'string' ? { detail } : {}),
    frames: frames.map((frame) => frame.trim()),
  };
}

/**
 * The parts of an unexpected error that are safe to log: the class name, a short string code (such as a SQLSTATE or
 * ECONNRESET) and the stack frames. The message is left out on purpose, and so is the first stack line, because a
 * message can quote names or keys (for example a PostgreSQL "Key (user_id)=(...)" detail) over several lines.
 */
export function describeUnexpectedError(exception: unknown, requestId?: string): string {
  if (!(exception instanceof Error)) return 'non-error thrown';
  const name = SAFE_TOKEN.test(exception.name) ? exception.name : 'Error';
  const code = (exception as { code?: unknown }).code;
  const parts = [name];
  if (typeof code === 'string' && SAFE_TOKEN.test(code)) parts.push(`code=${code}`);
  if (requestId !== undefined) parts.push(`requestId=${requestId}`);
  const frames = (exception.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line));
  return [parts.join(' '), ...frames].join('\n');
}
