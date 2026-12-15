import type { HoldView } from '@booking/booking-core';
import type { ConfirmResponse, HoldResponse } from '@booking/contracts';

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
