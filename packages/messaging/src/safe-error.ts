const SAFE_TOKEN = /^[\w.-]{1,64}$/;

/**
 * What a log line may say about an error: its class and a short code, never the message (it can quote a URL).
 * The code is a system code such as ECONNREFUSED, or the numeric AMQP reply code of a refused or closed connection.
 */
export function describeError(error: unknown): { errorClass: string; code?: string | number } {
  if (!(error instanceof Error)) return { errorClass: 'non-error' };
  const code = (error as { code?: unknown }).code;
  const safeCode = (typeof code === 'string' && SAFE_TOKEN.test(code)) || Number.isSafeInteger(code);
  return {
    errorClass: SAFE_TOKEN.test(error.name) ? error.name : 'Error',
    ...(safeCode ? { code: code as string | number } : {}),
  };
}
