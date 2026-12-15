const SAFE_TOKEN = /^[\w.-]{1,64}$/;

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
