import { Catch, HttpException, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError, sendError } from './api-error.js';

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
    // Never log the request or the message text: they may hold names or keys.
    this.logger.error(exception instanceof Error ? (exception.stack ?? exception.name) : 'non-error thrown');
    sendError(res, new ApiError(500, 'INTERNAL_ERROR', 'Internal error'));
  }
}
