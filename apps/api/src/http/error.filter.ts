import { Catch, HttpException, Logger } from '@nestjs/common';
import { isDeadlockError, isTemporaryDatabaseError } from '@booking/database';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError, sendError } from './api-error.js';
import { requestIdOf } from './request-context.js';
import { describeUnexpectedError } from './safe-error-log.js';

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof ApiError) return sendError(res, exception);
    // Unknown paths and anything else the framework rejects before a controller runs.
    if (exception instanceof HttpException && exception.getStatus() < 500) {
      const unknownPath = exception.getStatus() === 404;
      return sendError(
        res,
        new ApiError(exception.getStatus(), 'INVALID_REQUEST', unknownPath ? 'Unknown path' : 'Invalid request'),
      );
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
