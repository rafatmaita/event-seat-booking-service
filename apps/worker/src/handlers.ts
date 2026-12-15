import { expireHold } from '@booking/booking-core';
import type { LockedEvent, Tx } from '@booking/booking-core';
import type { WorkEnvelope, WorkType } from '@booking/contracts';

export type WorkHandler = (tx: Tx, locked: LockedEvent, work: WorkEnvelope) => Promise<'done' | 'early'>;
export type WorkHandlers = Record<WorkType, WorkHandler>;

export const handlers: WorkHandlers = {
  'hold.expire': (tx, locked, work) => {
    if (!('holdId' in work.payload)) throw new Error('hold.expire without a hold id');
    return expireHold(tx, locked, { holdId: work.payload.holdId, correlationId: work.correlationId });
  },
  // F02 replaces this. Until then it fails on purpose, so allocation work is retried and never lost.
  'waitlist.allocate': () => Promise.reject(new Error('waitlist.allocate is not implemented yet')),
};
