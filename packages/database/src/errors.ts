// Prisma's own codes for a connection that is missing, lost or too slow, and for a transaction that ran out of time.
const PRISMA_TEMPORARY = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2037']);

// SQLSTATE values that mean "try again later": lock, statement and idle-in-transaction timeouts (55P03, 57014,
// 25P03), the server stopping or not yet accepting connections (57P01 to 57P03), deadlock and serialization
// failure (40P01, 40001), and the classes for lost connections (08) and exhausted resources (53).
const SQLSTATE_TEMPORARY = /^(08|53)|^(55P03|57014|57P0[1-3]|25P03|40P01|40001)$/;

// Prisma's driver adapter names some failures by kind and gives no SQLSTATE: with the server stopped, a raw query
// fails as P2010 with cause.kind "DatabaseNotReachable".
const ADAPTER_TEMPORARY_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'TooManyConnections',
  'SocketTimeout',
  'TransactionAlreadyClosed',
  'TransactionWriteConflict',
]);

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  // The address resolved but the host or network is gone; the adapter rethrows these without a kind.
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
]);

// After PostgreSQL ends a session (for instance on idle_in_transaction_session_timeout), `pg` fails the next query
// with an error that has no code at all, only one of these messages. Used only when there is no code: an error with
// a code (22P02, say) can quote any text in its message, and is not temporary because of it.
const LOST_CONNECTION_MESSAGE =
  /Client has encountered a connection error and is not queryable|Connection terminated|timeout exceeded when trying to connect/;

const MAX_CAUSE_DEPTH = 5;
const DEADLOCK = '40P01';

/** True when the same request may work a moment later: a timeout, a missing or lost connection, a stopping server. */
export function isTemporaryDatabaseError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    if (isTemporaryHere(current)) return true;
    current = current.cause;
  }
  return false;
}

/** A deadlock (40P01) is still temporary, but the design says it cannot happen, so callers log it as an error. */
export function isDeadlockError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    const cause = adapterErrorCause(current);
    // The pg adapter keeps the SQLSTATE of a database error in `originalCode` and gives 40001 and 40P01 the same kind,
    // so the code, not the kind, tells a deadlock from a serialization failure.
    if (
      stringProperty(current, 'code') === DEADLOCK ||
      stringProperty(cause, 'code') === DEADLOCK ||
      stringProperty(cause, 'originalCode') === DEADLOCK
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

function isTemporaryHere(error: Error): boolean {
  const code = stringProperty(error, 'code');
  if (code === undefined && LOST_CONNECTION_MESSAGE.test(error.message)) return true;
  if (code !== undefined && (PRISMA_TEMPORARY.has(code) || NETWORK_CODES.has(code) || SQLSTATE_TEMPORARY.test(code))) {
    return true;
  }
  const adapterCause = adapterErrorCause(error);
  const sqlState = stringProperty(adapterCause, 'code');
  if (sqlState !== undefined && SQLSTATE_TEMPORARY.test(sqlState)) return true;
  const kind = stringProperty(adapterCause, 'kind');
  return kind !== undefined && ADAPTER_TEMPORARY_KINDS.has(kind);
}

/** Prisma reports a failed raw query as P2010 and keeps the details in meta.driverAdapterError.cause. */
function adapterErrorCause(error: Error): unknown {
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== 'object' || meta === null) return undefined;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== 'object' || adapterError === null) return undefined;
  return (adapterError as { cause?: unknown }).cause;
}

function stringProperty(value: unknown, name: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const property = (value as Record<string, unknown>)[name];
  return typeof property === 'string' ? property : undefined;
}
