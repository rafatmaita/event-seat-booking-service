import type { IdempotentRequest, Lookup } from '@booking/booking-core';
import type { Database } from '../client.js';

interface RecordRow {
  fingerprint: string;
  response_status: number;
  response_body: string;
}

/** Anything that can run a raw query: the pool-backed client, or the client of one transaction. */
type Queryable = Pick<Database, '$queryRawUnsafe'>;

/**
 * The live record for this user and key (SPEC 7.1). An expired record counts as absent. The clock is read inside
 * the statement: this is a read, and the caller needs no other "now".
 */
export async function findStoredResponse(db: Queryable, request: IdempotentRequest): Promise<Lookup> {
  const [row] = await db.$queryRawUnsafe<RecordRow[]>(
    `SELECT fingerprint, response_status, response_body FROM idempotency_records
      WHERE user_id = $1::text AND key = $2::text AND expires_at > clock_timestamp()`,
    request.userId,
    request.key,
  );
  if (!row) return { found: false };
  if (row.fingerprint !== request.fingerprint) return { found: true, matches: false };
  return { found: true, matches: true, response: { status: row.response_status, body: row.response_body } };
}
