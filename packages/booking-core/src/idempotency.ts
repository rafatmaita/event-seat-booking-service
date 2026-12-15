import type { InTransaction, Tx } from './ports.js';
import type { StoredResponse } from './result.js';

export interface IdempotentRequest {
  userId: string;
  key: string;
  fingerprint: string;
}

export type Lookup =
  { found: false } | { found: true; matches: false } | { found: true; matches: true; response: StoredResponse };

/**
 * SPEC 7.1 and 7.3 step 4. With a key: take the key lock, look again (a parallel copy may have finished while this
 * one waited), then run the work and store its answer in the same transaction. A 400 or 404 reaches this point
 * without ever taking the event lock, so the record's time comes from its own clock reading after the key lock.
 * An exception from `work` rolls everything back, so a 5xx is never stored.
 */
export async function runIdempotent(
  inTransaction: InTransaction,
  request: IdempotentRequest | null,
  work: (tx: Tx) => Promise<StoredResponse>,
): Promise<StoredResponse | 'key-reused'> {
  if (request === null) return inTransaction(work);
  return inTransaction(async (tx) => {
    await tx.lockIdempotencyKey(request.userId, request.key);
    const now = await tx.readClock();
    const earlier = await tx.findStoredResponse(request);
    if (earlier.found) return earlier.matches ? earlier.response : 'key-reused';
    const response = await work(tx);
    await tx.storeResponse(request, response, now);
    return response;
  });
}
