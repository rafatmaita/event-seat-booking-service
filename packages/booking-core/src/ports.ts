import type { Section } from '@booking/contracts';
import type { SeatPosition, WaitingEntry } from './allocation.js';
import type { IdempotentRequest, Lookup } from './idempotency.js';
import type { StoredResponse } from './result.js';

/** A timestamptz as PostgreSQL prints it, microseconds kept. A JavaScript Date would drop them. */
export type DbTime = string & { readonly __brand: 'DbTime' };

/** Proof that the event lock is held. `now` is the database clock read right after the lock was granted. */
export interface LockedEvent {
  eventId: string;
  now: DbTime;
}

/** A hold as the rules and the API see it. `expiresAt` is database text, UTC, microseconds kept. */
export interface HoldView {
  holdId: string;
  seatIds: string[];
  expiresAt: DbTime;
}

/** A waiting entry as the API shows it right after joining. */
export interface WaitlistView {
  entryId: string;
  section: Section;
  count: number;
  status: 'waiting';
  position: number;
}

export type HoldStatus = 'active' | 'confirmed' | 'expired' | 'cancelled';

/** What the rules need from storage, inside one transaction on one connection (SPEC section 4.1). */
export interface Tx {
  lockIdempotencyKey(userId: string, key: string): Promise<void>;
  /** Takes the event lock, then reads the clock. Null when there is no such event. */
  lockEvent(eventId: string): Promise<LockedEvent | null>;
  readClock(): Promise<DbTime>;
  /** The live record for this user and key. An expired one counts as absent. */
  findStoredResponse(request: IdempotentRequest): Promise<Lookup>;
  /** Stores the answer, overwriting an expired record in place. It lasts 24 hours from `now`. */
  storeResponse(request: IdempotentRequest, response: StoredResponse, now: DbTime): Promise<void>;
  /** The hold must already exist: the work becomes due when it expires. */
  enqueueHoldExpiry(locked: LockedEvent, work: { holdId: string; correlationId: string | null }): Promise<void>;
  enqueueAllocation(
    locked: LockedEvent,
    work: { cause: string; section: Section; correlationId: string | null },
  ): Promise<void>;
  completeWork(locked: LockedEvent, workKey: string): Promise<void>;
  /** Locks the outbox row of a delivered message, after the event lock. `missing`: no such row in this event. */
  lockWork(locked: LockedEvent, messageId: string): Promise<'pending' | 'completed' | 'missing'>;
  /** Does nothing when the row is already completed, as after `releaseHold`. */
  completeWorkById(locked: LockedEvent, messageId: string): Promise<void>;
  /** An early expiry message: due again at the hold's `expires_at`, to be published again by the relay. */
  rescheduleExpiry(locked: LockedEvent, holdId: string): Promise<void>;

  /** The user's active hold in this event. `overdue` means it ended at or before `locked.now`. */
  findActiveHold(locked: LockedEvent, userId: string): Promise<{ holdId: string; overdue: boolean } | null>;
  /** Every requested seat that is not `free`, sorted. A seat the event does not have counts as unavailable. */
  findUnavailableSeats(locked: LockedEvent, seatIds: string[]): Promise<string[]>;
  /** Inserts the hold, then its seats, then marks the seats `held`; `free` and `handoff` seats can be taken. */
  insertHold(
    locked: LockedEvent,
    hold: { userId: string; seatIds: string[]; waitlistEntryId: string | null },
  ): Promise<HoldView>;
  /** Frees the hold's seats, or hands them off where someone waits. Returns the sections that became handoff. */
  releaseSeats(locked: LockedEvent, holdId: string): Promise<Section[]>;
  endHold(locked: LockedEvent, holdId: string, to: 'cancelled' | 'expired'): Promise<void>;
  /** The event of a hold. A hold never changes its event, so this needs no lock. Null when there is no such hold. */
  findHoldEvent(holdId: string): Promise<string | null>;
  /** The hold in this event, seats sorted. `overdue` means it is active and ended at or before `locked.now`. */
  readHold(
    locked: LockedEvent,
    holdId: string,
  ): Promise<{ holdId: string; userId: string; status: HoldStatus; overdue: boolean; seatIds: string[] } | null>;
  /** Confirms an active hold: the hold, then the booking, its seats, and last the seats themselves. */
  bookHold(locked: LockedEvent, holdId: string): Promise<{ bookingId: string; seatIds: string[] }>;
  /** The sections where the user has a `waiting` entry. */
  findWaitingSections(locked: LockedEvent, userId: string): Promise<Section[]>;
  /** Adds a waiting entry with the next `seq`. `already-waiting`: the user waits in this section. */
  insertEntry(
    locked: LockedEvent,
    entry: { userId: string; section: Section; count: number },
  ): Promise<WaitlistView | 'already-waiting'>;
  /** The event and owner of an entry. An entry never changes its event, so this needs no lock. */
  findEntry(entryId: string): Promise<{ eventId: string; userId: string } | null>;
  /** No effect on an entry that is not waiting. */
  cancelWaitingEntry(locked: LockedEvent, entryId: string): Promise<void>;

  /** Active holds that ended at or before `locked.now` and belong to a user waiting in this section. */
  findOverdueHoldsOfWaiting(locked: LockedEvent, section: Section): Promise<{ holdId: string; userId: string }[]>;
  /** Waiting entries of the section by `seq`, without users who have an active hold. */
  readEligibleEntries(locked: LockedEvent, section: Section): Promise<(WaitingEntry & { userId: string })[]>;
  /** The section's `free` and `handoff` seats. Takes no row lock. */
  readAvailableSeats(locked: LockedEvent, section: Section): Promise<SeatPosition[]>;
  /** The entry has an offer now. It must be `waiting`. */
  markOffered(locked: LockedEvent, entryId: string): Promise<void>;
  /** Every `handoff` seat of the section that no offer took goes back on sale. */
  freeLeftoverSeats(locked: LockedEvent, section: Section): Promise<void>;
}

/**
 * Runs `work` in one transaction: it commits when `work` returns and rolls back when it throws.
 * `work` must never catch an SQL error and return normally: PostgreSQL has already rolled the transaction back, so
 * a normal return would report success for work that was not saved. Let the error escape.
 */
export type InTransaction = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
