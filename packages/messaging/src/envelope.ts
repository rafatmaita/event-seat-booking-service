import { parseWorkEnvelope } from '@booking/contracts';
import type { WorkEnvelope } from '@booking/contracts';

/** The envelope in a message body, or null: unknown type or version, or the wrong shape. Those go to the DLQ. */
export function parseEnvelope(content: Buffer): WorkEnvelope | null {
  return parseWorkEnvelope(content.toString('utf8'));
}
