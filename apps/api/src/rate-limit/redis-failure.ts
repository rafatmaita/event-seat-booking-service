import { describeUnexpectedError } from '../http/safe-error-log.js';

const REDIS_ERROR_PREFIX = /^([A-Z]{3,20})\b/;

/**
 * What a failed Redis command may write to the log: the class, a short code, the request id, the leading Redis error
 * word (WRONGTYPE, OOM, READONLY) and the stack frames. The message is left out because a Redis error can quote the
 * command arguments, which include the user id and the idempotency key.
 */
export function describeRedisFailure(error: unknown, requestId?: string): string {
  const [head = 'Error', ...frames] = describeUnexpectedError(error, requestId).split('\n');
  const prefix = error instanceof Error ? REDIS_ERROR_PREFIX.exec(error.message)?.[1] : undefined;
  return [prefix === undefined ? head : `${head} redis=${prefix}`, ...frames].join('\n');
}
