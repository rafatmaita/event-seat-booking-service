import type { WorkEnvelope } from '@booking/contracts';

/**
 * The fields every worker log line about one piece of work carries. `correlationId` is the request id of the API call
 * that caused the work, so one id finds the request line and the worker's lines. Never the payload: it is not needed.
 */
export function workLogFields(work: Pick<WorkEnvelope, 'messageId' | 'type' | 'correlationId'> | null): {
  messageId?: string;
  type?: string;
  correlationId?: string | null;
} {
  return work ? { messageId: work.messageId, type: work.type, correlationId: work.correlationId } : {};
}
