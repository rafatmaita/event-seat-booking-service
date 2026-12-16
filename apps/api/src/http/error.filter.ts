import { Catch, HttpException } from '@nestjs/common';
import { isTemporaryDatabaseError } from '@booking/database';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError, sendError } from './api-error.js';
import { bodyParserStatus } from './body.js';
import { logLevelOf } from '../logging.js';

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    if (exception instanceof ApiError) {
      if (exception.status >= 500) failed(req, res, exception.cause ?? exception, exception.status);
      return sendError(res, exception);
    }
    // Refusals of the framework and of the body parser (broken JSON, a charset, a body over 16 KB) and unknown paths.
    const refusal = exception instanceof HttpException ? exception.getStatus() : bodyParserStatus(exception);
    if (refusal === 413) {
      return sendError(res, new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large (16 KB at most)'));
    }
    if (refusal !== null && refusal < 500) {
      return refusal === 404
        ? sendError(res, new ApiError(404, 'INVALID_REQUEST', 'Unknown path'))
        : sendError(res, new ApiError(400, 'INVALID_REQUEST', 'Invalid request'));
    }
    // The request logger writes the one line of this failure, from `res.err` (see logging.ts). `failed` writes it itself
    // only when the client has already left and that line is gone.
    failed(req, res, exception, isTemporaryDatabaseError(exception) ? 503 : 500);
    // A timeout or a lost connection is the database's problem, not a bug: the client may try again (SPEC section 6).
    if (isTemporaryDatabaseError(exception)) {
      return sendError(res, new ApiError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable'));
    }
    sendError(res, new ApiError(500, 'INTERNAL_ERROR', 'Internal error'));
  }
}

/**
 * Hands the failure to the request logger, which logs it together with the status and the time. If the request line is
 * already written (the client or Nginx left first, so pino-http logged "request aborted"), the failure would be lost,
 * so it is logged here, once, at the level the request logger would have chosen.
 */
function failed(req: Request, res: Response, error: unknown, status: number): void {
  if (res.closed || res.destroyed || res.writableFinished) return logLateFailure(req, error, status);
  (res as { err?: unknown }).err = error;
}

/** The status a failure that nobody can answer any more stands for: a temporary database problem is a 503. */
export function statusOfFailure(error: unknown): number {
  if (error instanceof ApiError) return error.status;
  return isTemporaryDatabaseError(error) ? 503 : 500;
}

/**
 * Writes the failure of a request whose answer is already gone (the client left, or the deadline answered 503 first),
 * at the level the request logger would have chosen, with the status the client would have got, so that this line reads
 * like a normal one. The response itself never sent those headers, which the serializer would show as a null status.
 */
export function logLateFailure(req: Request, error: unknown, status: number): void {
  const log = (req as { log?: Record<'info' | 'warn' | 'error', (fields: object, message: string) => void> }).log;
  const failure = error instanceof ApiError ? (error.cause ?? (status >= 500 ? error : undefined)) : error;
  log?.[logLevelOf(status, failure)](
    { err: failure, res: { statusCode: status, headersSent: true } },
    'request failed after it was answered or the client left',
  );
}
