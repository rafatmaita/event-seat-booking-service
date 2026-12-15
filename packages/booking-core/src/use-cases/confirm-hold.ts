import { canonicalUuid } from '@booking/contracts';
import type { LockedEvent, Tx } from '../ports.js';
import type { Result } from '../result.js';

export interface HoldCommand {
  holdId: string;
  userId: string;
  correlationId: string;
}
export type Confirmed = { bookingId: string; seatIds: string[] };

const notFound = { ok: false, code: 'HOLD_NOT_FOUND', message: 'Hold not found' } as const;

/** SPEC 4.3 "Confirm". The hold's event is found first, because the event lock comes before reading the hold. */
export async function confirmHold(tx: Tx, input: HoldCommand): Promise<Result<Confirmed>> {
  // Work keys compare text, so the id is lowercase from here on.
  const holdId = canonicalUuid(input.holdId);
  const eventId = holdId === null ? null : await tx.findHoldEvent(holdId);
  if (holdId === null || eventId === null) return notFound;
  const locked = await tx.lockEvent(eventId);
  if (!locked) return notFound;
  return confirmLockedHold(tx, locked, { ...input, holdId });
}

/** Succeeds only if `locked.now` is before the deadline: at equality the hold has expired. */
export async function confirmLockedHold(tx: Tx, locked: LockedEvent, input: HoldCommand): Promise<Result<Confirmed>> {
  const hold = await tx.readHold(locked, input.holdId);
  // Someone else's hold looks the same as a missing one.
  if (!hold || hold.userId !== input.userId) return notFound;
  if (hold.status === 'expired' || hold.overdue) {
    return { ok: false, code: 'HOLD_EXPIRED', message: 'The hold has expired' };
  }
  if (hold.status !== 'active') return { ok: false, code: 'HOLD_NOT_ACTIVE', message: 'The hold is not active' };

  const booked = await tx.bookHold(locked, input.holdId);
  await tx.completeWork(locked, `hold.expire:${input.holdId}`);
  // The hold has ended: a waiting section where the owner was skipped for holding seats may now fit them.
  for (const section of await tx.findWaitingSections(locked, input.userId)) {
    await tx.enqueueAllocation(locked, { cause: input.holdId, section, correlationId: input.correlationId });
  }
  return { ok: true, value: booked };
}
