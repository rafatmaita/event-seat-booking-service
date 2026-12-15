import type { ErrorCode } from '@booking/contracts';

/**
 * Business errors are values, not exceptions: a 409 can commit real work (an overdue hold released, a stored
 * idempotency record), so it must not roll the transaction back.
 */
export type Result<T> =
  { ok: true; value: T } | { ok: false; code: ErrorCode; message: string; unavailable?: string[] };

/** The exact answer to a request: its status and the text sent to the client, as an idempotency record keeps it. */
export interface StoredResponse {
  status: number;
  body: string;
}
