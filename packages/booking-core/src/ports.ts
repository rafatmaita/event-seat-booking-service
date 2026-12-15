import type { Section } from '@booking/contracts';

/** A timestamptz as PostgreSQL prints it, microseconds kept. A JavaScript Date would drop them. */
export type DbTime = string & { readonly __brand: 'DbTime' };

/** Proof that the event lock is held. `now` is the database clock read right after the lock was granted. */
export interface LockedEvent {
  eventId: string;
  now: DbTime;
}

/** What the rules need from storage, inside one transaction on one connection (SPEC section 4.1). */
export interface Tx {
  lockIdempotencyKey(userId: string, key: string): Promise<void>;
  /** Takes the event lock, then reads the clock. Null when there is no such event. */
  lockEvent(eventId: string): Promise<LockedEvent | null>;
  readClock(): Promise<DbTime>;
  /** The hold must already exist: the work becomes due when it expires. */
  enqueueHoldExpiry(locked: LockedEvent, work: { holdId: string; correlationId: string | null }): Promise<void>;
  enqueueAllocation(
    locked: LockedEvent,
    work: { cause: string; section: Section; correlationId: string | null },
  ): Promise<void>;
  completeWork(locked: LockedEvent, workKey: string): Promise<void>;
}

/** Runs `work` in one transaction: it commits when `work` returns and rolls back when it throws. */
export type InTransaction = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
