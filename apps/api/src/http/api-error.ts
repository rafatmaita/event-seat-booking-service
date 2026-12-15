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
  ) {
    super(message);
  }
}

/** The one error shape of SPEC section 6. */
export function sendError(res: Response, error: ApiError): void {
  const { unavailable, retryAfterSeconds } = error.extra;
  const body: ErrorResponse = { error: { code: error.code, message: error.message } };
  if (unavailable) {
    body.error.unavailable = unavailable;
    body.unavailable = unavailable;
  }
  if (retryAfterSeconds !== undefined) res.set('Retry-After', String(retryAfterSeconds));
  res.status(error.status).json(body);
}
