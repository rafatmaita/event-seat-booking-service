import type { HoldView, Result, StoredResponse } from '@booking/booking-core';
import type { ConfirmResponse, ErrorCode, HoldResponse } from '@booking/contracts';
import { errorBody } from '../http/api-error.js';

const STATUS: Record<ErrorCode, number> = {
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

/** The database prints microseconds; the API shows milliseconds, cut and not rounded, like a JavaScript Date. */
const toMilliseconds = (time: string): string => time.replace(/(\.\d{3})\d*Z$/, '$1Z');

export const holdCreated = (hold: HoldView): { status: number; body: HoldResponse } => ({
  status: 201,
  body: { holdId: hold.holdId, seatIds: hold.seatIds, status: 'active', expiresAt: toMilliseconds(hold.expiresAt) },
});

export const holdConfirmed = (booking: {
  bookingId: string;
  seatIds: string[];
}): { status: number; body: ConfirmResponse } => ({
  status: 200,
  body: booking,
});
