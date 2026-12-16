import type { ErrorCode, ErrorResponse } from '@booking/contracts';
import type { Response } from 'express';

interface ErrorExtra {
  unavailable?: string[];
  retryAfterSeconds?: number;
}

/** A business or request error with its HTTP status. Business outcomes are returned, not thrown; this is for the edge. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly extra: ErrorExtra = {},
    options?: { cause: unknown },
  ) {
    super(message, options);
  }
}

/** The one error shape of SPEC section 6. The unavailable seats are in both places the contract could mean. */
export function errorBody(code: ErrorCode, message: string, unavailable?: string[]): ErrorResponse {
  const body: ErrorResponse = { error: { code, message } };
  if (unavailable) {
    body.error.unavailable = unavailable;
    body.unavailable = unavailable;
  }
  return body;
}

export function sendError(res: Response, error: ApiError): void {
  const { unavailable, retryAfterSeconds } = error.extra;
  const body = errorBody(error.code, error.message, unavailable);
  if (retryAfterSeconds !== undefined) res.set('Retry-After', String(retryAfterSeconds));
  res.status(error.status).json(body);
}
