import type { HoldView, LockedEvent, Tx } from '../ports.js';

/** Creates the hold and its expiry work in the caller's transaction. The seats must be free (or handoff, for an offer). */
export async function placeHold(
  tx: Tx,
  locked: LockedEvent,
  hold: { userId: string; seatIds: string[]; waitlistEntryId: string | null; correlationId: string | null },
): Promise<HoldView> {
  const { correlationId, ...rest } = hold;
  const view = await tx.insertHold(locked, rest);
  await tx.enqueueHoldExpiry(locked, { holdId: view.holdId, correlationId });
  return view;
}
