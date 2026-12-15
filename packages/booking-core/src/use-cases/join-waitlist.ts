import type { Section } from '@booking/contracts';
import type { Tx, WaitlistView } from '../ports.js';
import type { Result } from '../result.js';

/** SPEC section 6: one waiting entry per user and section. `seq` is assigned under the event lock, so it is the order. */
export async function joinWaitlist(
  tx: Tx,
  input: { eventId: string; userId: string; section: Section; count: number },
): Promise<Result<WaitlistView>> {
  const locked = await tx.lockEvent(input.eventId);
  if (!locked) return { ok: false, code: 'EVENT_NOT_FOUND', message: 'Event not found' };
  const entry = await tx.insertEntry(locked, { userId: input.userId, section: input.section, count: input.count });
  if (entry === 'already-waiting') {
    return { ok: false, code: 'ALREADY_ON_WAITLIST', message: 'You are already waiting in this section' };
  }
  return { ok: true, value: entry };
}
