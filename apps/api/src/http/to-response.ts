import type { Result, StoredResponse } from '@booking/booking-core';
import type { ErrorCode } from '@booking/contracts';
import type { Response } from 'express';
import { errorBody } from './api-error.js';

export const STATUS: Record<ErrorCode, number> = {
  INVALID_REQUEST: 400,
  EVENT_NOT_FOUND: 404,
  HOLD_NOT_FOUND: 404,
  WAITLIST_ENTRY_NOT_FOUND: 404,
  SEAT_UNAVAILABLE: 409,
  ACTIVE_HOLD_EXISTS: 409,
  HOLD_EXPIRED: 409,
  HOLD_NOT_ACTIVE: 409,
  ALREADY_ON_WAITLIST: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
};

/** The text and status to send, and to store when the request has an idempotency key. */
export function toResponse<T>(
  result: Result<T>,
  success: (value: T) => { status: number; body: unknown },
): StoredResponse {
  if (result.ok) {
    const { status, body } = success(result.value);
    return { status, body: JSON.stringify(body) };
  }
  return {
    status: STATUS[result.code],
    body: JSON.stringify(errorBody(result.code, result.message, result.unavailable)),
  };
}

/** Sends an answer made by `toResponse`: a 204 has no body and no content type. */
export function sendStored(res: Response, answer: StoredResponse): void {
  if (res.headersSent) return; // the request deadline already answered 503; the late result of the handler is dropped
  if (answer.status === 204) res.status(204).end();
  else res.status(answer.status).type('application/json').send(answer.body);
}
