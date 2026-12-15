import type { HoldView, Tx } from '../ports.js';
import type { Result } from '../result.js';
import { placeHold } from './place-hold.js';
import { releaseHold } from './release-hold.js';

/** SPEC 4.3 "Create hold". ACTIVE_HOLD_EXISTS is checked before SEAT_UNAVAILABLE. */
export async function createHold(
  tx: Tx,
  input: { eventId: string; userId: string; seatIds: string[]; correlationId: string },
): Promise<Result<HoldView>> {
  const { eventId, userId, seatIds, correlationId } = input;
  const locked = await tx.lockEvent(eventId);
  if (!locked) return { ok: false, code: 'EVENT_NOT_FOUND', message: 'Event not found' };

  const active = await tx.findActiveHold(locked, userId);
  if (active && !active.overdue) {
    return { ok: false, code: 'ACTIVE_HOLD_EXISTS', message: 'You already have an active hold' };
  }
  // Their own overdue hold has not been processed yet: end it here, so the user does not wait for the worker.
  if (active) await releaseHold(tx, locked, { holdId: active.holdId, userId }, 'expired', correlationId);

  const unavailable = await tx.findUnavailableSeats(locked, seatIds);
  if (unavailable.length > 0) {
    return { ok: false, code: 'SEAT_UNAVAILABLE', message: 'Some seats are not available', unavailable };
  }
  return { ok: true, value: await placeHold(tx, locked, { userId, seatIds, waitlistEntryId: null, correlationId }) };
}
