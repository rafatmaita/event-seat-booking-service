import { canonicalUuid } from '@booking/contracts';
import type { Tx } from '../ports.js';
import type { Result } from '../result.js';

/**
 * SPEC section 6. Leaving twice, or leaving an entry that was already offered, is a harmless 204: an offer is a
 * hold and is cancelled as one. Unknown and foreign entries look the same.
 */
export async function leaveWaitlist(tx: Tx, input: { entryId: string; userId: string }): Promise<Result<null>> {
  const notFound = { ok: false, code: 'WAITLIST_ENTRY_NOT_FOUND', message: 'Waitlist entry not found' } as const;
  const entryId = canonicalUuid(input.entryId);
  const entry = entryId === null ? null : await tx.findEntry(entryId);
  if (entryId === null || !entry || entry.userId !== input.userId) return notFound;
  const locked = await tx.lockEvent(entry.eventId);
  if (!locked) return notFound;
  await tx.cancelWaitingEntry(locked, entryId);
  return { ok: true, value: null };
}
