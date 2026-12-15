// This file imports nothing, so unit tests can load it without a build.

const SAFE_TOKEN = /^[\w.-]{1,64}$/;

/**
 * What the pool logs about an error on an idle connection: the class name and a short string code, never the
 * message, which can quote a host, a user or a connection string.
 */
export function describePoolError(error: unknown): string {
  if (!(error instanceof Error)) return 'database pool error: non-error value';
  const name = SAFE_TOKEN.test(error.name) ? error.name : 'Error';
  const code = (error as { code?: unknown }).code;
  const suffix = typeof code === 'string' && SAFE_TOKEN.test(code) ? ` code=${code}` : '';
  return `database pool error: ${name}${suffix}`;
}

export function logPoolError(error: unknown): void {
  process.stderr.write(`${JSON.stringify({ level: 'warn', msg: describePoolError(error) })}\n`);
}
