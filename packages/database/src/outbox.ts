import { parseWorkEnvelope } from '@booking/contracts';
import type { ClaimedWork, OutboxPort } from '@booking/contracts';
import type { Database } from './client.js';

/** A relay that dies leaves its rows due again after this long. */
const LEASE = "interval '30 seconds'";

/**
 * The relay's SQL (SPEC section 5). None of it takes the event lock, and each statement either locks its rows with
 * SKIP LOCKED or changes one row, so it never holds one row while waiting for another (section 4.1). The one-row
 * updates (markPublished, recordFailure) may wait briefly for a row that a consumer has locked.
 *
 * The lease comes back as text and goes into the next statement as text cast to timestamptz. Through a JavaScript
 * Date it would lose its microseconds, never match, and every message would be sent again after 30 s.
 */
export function createOutbox(db: Database, log?: { error(fields: object, message: string): void }): OutboxPort {
  return {
    async claimDue(limit) {
      const claimed = await db.$queryRawUnsafe<{ id: string; envelope: string; claim: string }[]>(
        `WITH due AS (
           SELECT id FROM outbox
            WHERE published_at IS NULL AND completed_at IS NULL AND available_at <= clock_timestamp()
              AND (claimed_until IS NULL OR claimed_until <= clock_timestamp())
            ORDER BY available_at, id
            LIMIT $1::int
              FOR UPDATE SKIP LOCKED)
         UPDATE outbox o SET claimed_until = clock_timestamp() + ${LEASE}
           FROM due WHERE o.id = due.id
         RETURNING o.id::text AS id, o.claimed_until::text AS claim,
                   jsonb_build_object(
                     'messageId', o.id::text, 'type', o.type, 'schemaVersion', o.schema_version,
                     'correlationId', o.correlation_id, 'eventId', o.event_id, 'payload', o.payload,
                     'createdAt', to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text AS envelope`,
        limit,
      );
      // A row that does not parse (nothing writes one) keeps its lease and is looked at again after it ends.
      return claimed.flatMap(({ id, envelope, claim }): ClaimedWork[] => {
        const parsed = parseWorkEnvelope(envelope);
        if (!parsed) log?.error({ messageId: id }, 'an outbox row does not hold a valid envelope, it is not published');
        return parsed ? [{ envelope: parsed, claim }] : [];
      });
    },

    async markPublished({ envelope, claim }) {
      const marked = await db.$executeRawUnsafe(
        `UPDATE outbox SET published_at = clock_timestamp()
          WHERE id = $1::uuid AND claimed_until = $2::timestamptz AND published_at IS NULL AND completed_at IS NULL`,
        envelope.messageId,
        claim,
      );
      return marked === 1;
    },

    async recordFailure(messageId, errorClass) {
      await db.$executeRawUnsafe(
        'UPDATE outbox SET last_error = left($2::text, 200) WHERE id = $1::uuid',
        messageId,
        errorClass,
      );
    },
  };
}
