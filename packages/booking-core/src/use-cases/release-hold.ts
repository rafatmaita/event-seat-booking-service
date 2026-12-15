import type { LockedEvent, Tx } from '../ports.js';

/**
 * SPEC 4.3 "Release" and "Recheck", shared by cancel, expiry and an overdue hold met by a new request.
 * Seats go to handoff where someone waits, else they are free at once. The ended hold's owner is reconsidered in
 * every section where they still wait. Both reasons can name one section; the work key makes that one item.
 */
export async function releaseHold(
  tx: Tx,
  locked: LockedEvent,
  hold: { holdId: string; userId: string },
  to: 'cancelled' | 'expired',
  correlationId: string | null,
): Promise<void> {
  const handoff = await tx.releaseSeats(locked, hold.holdId);
  await tx.endHold(locked, hold.holdId, to);
  await tx.completeWork(locked, `hold.expire:${hold.holdId}`);
  const rechecked = await tx.findWaitingSections(locked, hold.userId);
  for (const section of new Set([...handoff, ...rechecked])) {
    await tx.enqueueAllocation(locked, { cause: hold.holdId, section, correlationId });
  }
}
