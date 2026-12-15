import { allocateSection, expireHold } from '@booking/booking-core';
import type { LockedEvent, Tx } from '@booking/booking-core';
import type { WorkEnvelope, WorkType } from '@booking/contracts';

export type WorkHandler = (tx: Tx, locked: LockedEvent, work: WorkEnvelope) => Promise<'done' | 'early'>;
export type WorkHandlers = Record<WorkType, WorkHandler>;

export const handlers: WorkHandlers = {
  'hold.expire': (tx, locked, work) => {
    if (!('holdId' in work.payload)) throw new Error('hold.expire without a hold id');
    return expireHold(tx, locked, { holdId: work.payload.holdId, correlationId: work.correlationId });
  },
  'waitlist.allocate': async (tx, locked, work) => {
    if (!('section' in work.payload)) throw new Error('waitlist.allocate without a section');
    await allocateSection(tx, locked, { section: work.payload.section, correlationId: work.correlationId });
    return 'done';
  },
};
