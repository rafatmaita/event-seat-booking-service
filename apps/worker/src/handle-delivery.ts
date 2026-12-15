import type { InTransaction } from '@booking/booking-core';
import type { OutboxPort } from '@booking/contracts';
import { describeError, parseEnvelope } from '@booking/messaging';
import type { Verdict } from '@booking/messaging';
import type { WorkHandlers } from './handlers.js';

export interface DeliveryLog {
  warn(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

/**
 * SPEC section 5, point 3: event lock (which reads the clock), outbox row lock, effect, `completed_at`, commit.
 * The caller acks after this returns. A missing event or row means the work was finished and cleaned up: nothing
 * changes. Any exception rolls back and escapes, so the caller rejects the message for retry.
 */
export async function handleDelivery(
  inTransaction: InTransaction,
  handlers: WorkHandlers,
  content: Buffer,
  log?: DeliveryLog,
): Promise<Verdict> {
  const work = parseEnvelope(content);
  if (!work) return 'dead-letter';
  const { messageId, type } = work;

  return inTransaction<Verdict>(async (tx) => {
    const locked = await tx.lockEvent(work.eventId);
    const state = locked ? await tx.lockWork(locked, messageId) : 'missing';
    if (!locked || state === 'missing') {
      log?.warn({ messageId, type }, 'work not found, it was finished and cleaned up or its event is gone');
      return 'ack';
    }
    if (state === 'completed') return 'ack';
    const outcome = await handlers[type](tx, locked, work);
    if (outcome === 'done') await tx.completeWorkById(locked, messageId);
    return 'ack';
  });
}

/** After a failed attempt has rolled back, keeps the error class on the row (best effort) and rethrows. */
export function recordingFailures(
  outbox: OutboxPort,
  log: DeliveryLog,
  handle: (content: Buffer) => Promise<Verdict>,
): (content: Buffer) => Promise<Verdict> {
  return async (content) => {
    try {
      return await handle(content);
    } catch (error) {
      const { errorClass } = describeError(error);
      const work = parseEnvelope(content);
      log.error({ messageId: work?.messageId, type: work?.type, errorClass }, 'work failed, it will be retried');
      if (work) {
        await outbox.recordFailure(work.messageId, errorClass).catch((failure: unknown) => {
          log.error(describeError(failure), 'could not record the failure on the outbox row');
        });
      }
      throw error;
    }
  };
}
