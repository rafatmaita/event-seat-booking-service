import { Catch, HttpException } from '@nestjs/common';
import { isTemporaryDatabaseError } from '@booking/database';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError, sendError } from './api-error.js';
import { bodyParserStatus } from './body.js';

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof ApiError) {
      if (exception.status >= 500) failed(res, exception.cause ?? exception);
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
    // The request logger writes the one line of this failure, from `res.err` (see logging.ts); nothing is logged here.
    failed(res, exception);
    // A timeout or a lost connection is the database's problem, not a bug: the client may try again (SPEC section 6).
    if (isTemporaryDatabaseError(exception)) {
      return sendError(res, new ApiError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable'));
    }
    sendError(res, new ApiError(500, 'INTERNAL_ERROR', 'Internal error'));
  }
}

/** Hands the failure to the request logger, which logs it together with the status and the time. */
function failed(res: Response, error: unknown): void {
  (res as { err?: unknown }).err = error;
}
