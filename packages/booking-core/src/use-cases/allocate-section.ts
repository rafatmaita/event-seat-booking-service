import type { Section } from '@booking/contracts';
import { allocateSeats } from '../allocation.js';
import type { LockedEvent, Tx } from '../ports.js';
import { placeHold } from './place-hold.js';
import { releaseHold } from './release-hold.js';

/**
 * SPEC 4.3 "Allocate", for one section, under the event lock. A waiting user whose hold has ended but is not yet
 * processed keeps their turn, so those holds are released first. Each offer is a hold made with `placeHold`: its row
 * is written before the seats change, which is where T3 stops a worker.
 */
export async function allocateSection(
  tx: Tx,
  locked: LockedEvent,
  work: { section: Section; correlationId: string | null },
): Promise<void> {
  const { section, correlationId } = work;
  for (const hold of await tx.findOverdueHoldsOfWaiting(locked, section)) {
    await releaseHold(tx, locked, hold, 'expired', correlationId);
  }
  const entries = await tx.readEligibleEntries(locked, section);
  const available = await tx.readAvailableSeats(locked, section);
  const userOf = new Map(entries.map((entry) => [entry.entryId, entry.userId]));
  for (const offer of allocateSeats(available, entries)) {
    const userId = userOf.get(offer.entryId);
    if (userId === undefined) throw new Error('an offer names an entry that was not eligible');
    await placeHold(tx, locked, { userId, seatIds: offer.seatIds, waitlistEntryId: offer.entryId, correlationId });
    await tx.markOffered(locked, offer.entryId);
  }
  await tx.freeLeftoverSeats(locked, section);
}
