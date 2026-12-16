import { loggerOptions } from '@booking/config';
import type { LogLevel } from '@booking/config';
import type { IncomingMessage } from 'node:http';
import { isDeadlockError } from '@booking/database';
import { pinoHttp } from 'pino-http';
import type { Options } from 'pino-http';
import { errorFields } from './http/safe-error-log.js';

export interface HttpLoggerOptions {
  level: LogLevel;
  instanceId: string;
  requestId: (req: IncomingMessage) => string;
  /** Tests pass a memory stream; the API writes to standard output. */
  stream?: NodeJS.WritableStream;
}

const MAX_PATH = 200;

/**
 * A 503 means "try again later" (a timeout, a lost connection, Redis away) and is a warning; a deadlock cannot happen
 * by design (SPEC 4.1), and every other 5xx is a bug, so those are errors.
 */
export function logLevelOf(statusCode: number, failure: unknown): 'info' | 'warn' | 'error' {
  if (statusCode === 503 && !isDeadlockError(failure)) return 'warn';
  return failure || statusCode >= 500 ? 'error' : 'info';
}

/**
 * One line per request, written from a whitelist: id, method, path without the query, status and time. Headers, query
 * and body are never copied, so a user name, an idempotency key or a credential cannot reach the log even by mistake.
 */
export function httpLoggerOptions({ level, instanceId, requestId }: Omit<HttpLoggerOptions, 'stream'>): Options {
  return {
    ...loggerOptions(level, instanceId),
    genReqId: (req) => requestId(req),
    autoLogging: { ignore: (req) => req.url === '/health' },
    customLogLevel: (_req, res, error) => logLevelOf(res.statusCode, error ?? (res as { err?: unknown }).err),
    serializers: {
      // The error filter hands the failure over on `res.err`. Only class, code and frames are written, never the
      // message, which can quote a user name or a key.
      // pino-http hands over the standard serialisation, which keeps the original error as `raw`.
      err: (serialized: { raw?: unknown }) => errorFields(serialized.raw ?? serialized),
      req: (req: { id: unknown; method: string; url: string }) => ({
        id: req.id,
        method: req.method,
        url: req.url.split('?')[0]?.slice(0, MAX_PATH),
      }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
  };
}

/** The request logger, to be mounted before every other middleware so that refused requests are logged too. */
export function createHttpLogger({ stream, ...options }: HttpLoggerOptions) {
  return pinoHttp(httpLoggerOptions(options), stream);
}
