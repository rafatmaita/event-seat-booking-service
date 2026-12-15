import { loggerOptions } from '@booking/config';
import type { LogLevel } from '@booking/config';
import type { IncomingMessage } from 'node:http';
import { pinoHttp } from 'pino-http';
import type { Options } from 'pino-http';

export interface HttpLoggerOptions {
  level: LogLevel;
  instanceId: string;
  requestId: (req: IncomingMessage) => string;
  /** Tests pass a memory stream; the API writes to standard output. */
  stream?: NodeJS.WritableStream;
}

const MAX_PATH = 200;

/**
 * One line per request, written from a whitelist: id, method, path without the query, status and time. Headers, query
 * and body are never copied, so a user name, an idempotency key or a credential cannot reach the log even by mistake.
 */
export function httpLoggerOptions({ level, instanceId, requestId }: Omit<HttpLoggerOptions, 'stream'>): Options {
  return {
    ...loggerOptions(level, instanceId),
    genReqId: (req) => requestId(req),
    autoLogging: { ignore: (req) => req.url === '/health' },
    customLogLevel: (_req, res, error) => (error || res.statusCode >= 500 ? 'error' : 'info'),
    serializers: {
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
