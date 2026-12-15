import type { LogLevel } from './env.js';

/**
 * Options for Pino, shared by the API and the worker. Logs never contain user names, idempotency keys or request
 * bodies, so these places are removed even if someone logs a whole request by mistake.
 */
export function loggerOptions(level: LogLevel, instanceId: string) {
  return {
    level,
    base: { instance: instanceId },
    redact: {
      paths: [
        'req.headers["x-user-id"]',
        'req.headers["idempotency-key"]',
        'req.body',
        'headers["x-user-id"]',
        'headers["idempotency-key"]',
        'body',
        'userId',
        'idempotencyKey',
      ],
      remove: true,
    },
  };
}
