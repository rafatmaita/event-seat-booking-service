import type { InTransaction } from '@booking/booking-core';
import type { Database } from './client.js';
import { Prisma } from './generated/client.js';
import { createTx } from './tx.js';

/**
 * Prisma's defaults (2 s to get a connection, 5 s to finish) would fail requests that only queue for the event
 * lock, as in T1. The database's own timeouts (SPEC section 4.1) end a stuck statement long before these do.
 */
export const TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 20_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
};

export function createInTransaction(db: Database): InTransaction {
  return (work) => db.$transaction((client) => work(createTx(client)), TRANSACTION_OPTIONS);
}
