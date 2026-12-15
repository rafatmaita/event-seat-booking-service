import { Catch, HttpException, Logger } from '@nestjs/common';
import { isDeadlockError, isTemporaryDatabaseError } from '@booking/database';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError, sendError } from './api-error.js';
import { bodyParserStatus } from './body.js';
import { requestIdOf } from './request-context.js';
import { describeUnexpectedError } from './safe-error-log.js';

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof ApiError) return sendError(res, exception);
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
    // Never log the request or the message text: they may hold names or keys. Only class, code, request id and frames.
    const req = host.switchToHttp().getRequest<Request>();
    const description = describeUnexpectedError(exception, requestIdOf(req));
    // A timeout or a lost connection is the database's problem, not a bug: the client may try again (SPEC section 6).
    if (isTemporaryDatabaseError(exception)) {
      // The lock order rules out deadlocks (SPEC section 4.1), so one means a bug: still 503, but loud.
      if (isDeadlockError(exception)) this.logger.error(description);
      else this.logger.warn(description);
      return sendError(res, new ApiError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable'));
    }
    this.logger.error(description);
    sendError(res, new ApiError(500, 'INTERNAL_ERROR', 'Internal error'));
  }
}
