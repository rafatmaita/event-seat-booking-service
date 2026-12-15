import { SECTIONS } from './seat-id.js';
import type { Section } from './seat-id.js';
import { isUuid } from './uuid.js';

export type WorkType = 'hold.expire' | 'waitlist.allocate';

/** What travels through RabbitMQ (SPEC section 5). No user names. */
export interface WorkEnvelope {
  messageId: string;
  type: WorkType;
  schemaVersion: 1;
  correlationId: string | null;
  eventId: string;
  payload: { holdId: string } | { section: Section };
  createdAt: string;
}

/** An outbox row claimed by one relay. `claim` is `claimed_until` as database text, never a Date. */
export interface ClaimedWork {
  envelope: WorkEnvelope;
  claim: string;
}

export interface OutboxPort {
  claimDue(limit: number): Promise<ClaimedWork[]>;
  /** False: the row is no longer this claim's, or is completed, so nothing was marked. */
  markPublished(work: ClaimedWork): Promise<boolean>;
  /** Writes `last_error`. Only the class of the error, never its message. */
  recordFailure(messageId: string, errorClass: string): Promise<void>;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The envelope in the JSON text, or null for anything else: bad JSON, an unknown type or version, a wrong shape. */
export function parseWorkEnvelope(text: string): WorkEnvelope | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { messageId, type, schemaVersion, correlationId, eventId, payload, createdAt } = value as Record<
    string,
    unknown
  >;
  if (schemaVersion !== 1 || !isText(messageId) || !isUuid(messageId) || !isText(eventId) || !isText(createdAt))
    return null;
  if (correlationId !== null && typeof correlationId !== 'string') return null;
  if (typeof payload !== 'object' || payload === null) return null;
  const common = { messageId, schemaVersion, correlationId, eventId, createdAt } as const;
  const { holdId, section } = payload as Record<string, unknown>;
  if (type === 'hold.expire' && isText(holdId) && isUuid(holdId)) {
    return { ...common, type, payload: { holdId } };
  }
  if (type === 'waitlist.allocate' && SECTIONS.some((known) => known === section)) {
    return { ...common, type, payload: { section: section as Section } };
  }
  return null;
}
