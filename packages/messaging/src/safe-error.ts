const SAFE_TOKEN = /^[\w.-]{1,64}$/;

/** What a log line may say about an error: its class and a short code, never the message (it can quote a URL). */
export function describeError(error: unknown): { errorClass: string; code?: string } {
  if (!(error instanceof Error)) return { errorClass: 'non-error' };
  const code = (error as { code?: unknown }).code;
  return {
    errorClass: SAFE_TOKEN.test(error.name) ? error.name : 'Error',
    ...(typeof code === 'string' && SAFE_TOKEN.test(code) ? { code } : {}),
  };
}
