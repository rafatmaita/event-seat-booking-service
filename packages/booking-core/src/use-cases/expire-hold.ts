import { canonicalUuid } from '@booking/contracts';
import type { LockedEvent, Tx } from '../ports.js';
import { releaseHold } from './release-hold.js';

/**
 * SPEC 4.3 "Expiry". `early` means the message came before the deadline: the work is due again at `expires_at`.
 * A hold that is gone or no longer active needs nothing, whoever ended it.
 */
export async function expireHold(
  tx: Tx,
  locked: LockedEvent,
  work: { holdId: string; correlationId: string | null },
): Promise<'done' | 'early'> {
  const holdId = canonicalUuid(work.holdId); // work keys compare text, so the id is lowercase from here on
  const hold = holdId === null ? null : await tx.readHold(locked, holdId);
  if (holdId === null || !hold || hold.status !== 'active') return 'done';
  if (!hold.overdue) {
    await tx.rescheduleExpiry(locked, holdId);
    return 'early';
  }
  await releaseHold(tx, locked, { holdId, userId: hold.userId }, 'expired', work.correlationId);
  return 'done';
}
