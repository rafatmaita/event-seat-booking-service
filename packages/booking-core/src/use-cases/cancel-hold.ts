import { canonicalUuid } from '@booking/contracts';
import type { Tx } from '../ports.js';
import type { Result } from '../result.js';
import type { HoldCommand } from './confirm-hold.js';
import { releaseHold } from './release-hold.js';

/** SPEC 4.3 "Cancel". An overdue hold is `HOLD_NOT_ACTIVE`: the API has no `HOLD_EXPIRED` here. */
export async function cancelHold(tx: Tx, input: HoldCommand): Promise<Result<null>> {
  const notFound = { ok: false, code: 'HOLD_NOT_FOUND', message: 'Hold not found' } as const;
  const holdId = canonicalUuid(input.holdId); // work keys compare text, so the id is lowercase from here on
  const eventId = holdId === null ? null : await tx.findHoldEvent(holdId);
  if (holdId === null || eventId === null) return notFound;
  const locked = await tx.lockEvent(eventId);
  if (!locked) return notFound;

  const hold = await tx.readHold(locked, holdId);
  if (!hold || hold.userId !== input.userId) return notFound;
  if (hold.status !== 'active' || hold.overdue) {
    return { ok: false, code: 'HOLD_NOT_ACTIVE', message: 'The hold is not active' };
  }
  await releaseHold(tx, locked, { holdId, userId: input.userId }, 'cancelled', input.correlationId);
  return { ok: true, value: null };
}
