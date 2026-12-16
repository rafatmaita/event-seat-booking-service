import { describe, expect, it } from 'vitest';
import { isDeadlockError, isTemporaryDatabaseError } from '../../packages/database/src/errors.js';

/** Shaped like what Prisma 7 with the pg adapter threw while the server was stopped (observed, not invented). */
const prismaRawQueryFailed = (cause: object) =>
  Object.assign(new Error('Raw query failed'), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2010',
    meta: { driverAdapterError: { name: 'DriverAdapterError', cause } },
  });

describe('isTemporaryDatabaseError', () => {
  it.each([
    ['server not reachable', prismaRawQueryFailed({ kind: 'DatabaseNotReachable', host: 'postgres', port: 5432 })],
    ['lock timeout', prismaRawQueryFailed({ kind: 'postgres', code: '55P03' })],
    ['server shutting down', prismaRawQueryFailed({ kind: 'postgres', code: '57P01' })],
    ['too many connections', prismaRawQueryFailed({ kind: 'TooManyConnections' })],
    ['pool timeout', Object.assign(new Error('Timed out fetching a connection'), { code: 'P2024' })],
    ['transaction timeout', Object.assign(new Error('Transaction API error'), { code: 'P2028' })],
    ['connection reset', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    [
      'host unreachable',
      Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH', syscall: 'connect' }),
    ],
    ['host down', Object.assign(new Error('connect EHOSTDOWN'), { code: 'EHOSTDOWN', syscall: 'connect' })],
    [
      'network unreachable',
      Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH', syscall: 'connect' }),
    ],
    ['lost connection without any code', new Error('Client has encountered a connection error and is not queryable')],
    ['pg reports a terminated connection', new Error('Connection terminated unexpectedly')],
    ['wrapped in another error', new Error('outer', { cause: new Error('Connection terminated unexpectedly') })],
  ])('%s is temporary', (_name, error) => {
    expect(isTemporaryDatabaseError(error)).toBe(true);
  });

  it.each([
    ['division by zero', prismaRawQueryFailed({ kind: 'postgres', code: '22012' })],
    ['unique violation', prismaRawQueryFailed({ kind: 'UniqueConstraintViolation' })],
    ['a plain error', new Error('boom')],
    [
      'a coded error whose message quotes a lost connection',
      Object.assign(new Error('invalid input syntax: "Connection terminated"'), { code: '22P02' }),
    ],
    ['a string', 'Connection terminated unexpectedly'],
    ['nothing', undefined],
  ])('%s is not temporary', (_name, error) => {
    expect(isTemporaryDatabaseError(error)).toBe(false);
  });
});

describe('isDeadlockError', () => {
  it('finds 40P01 as a code, in the adapter cause and in a wrapped error', () => {
    expect(isDeadlockError(Object.assign(new Error('deadlock detected'), { code: '40P01' }))).toBe(true);
    expect(isDeadlockError(prismaRawQueryFailed({ kind: 'postgres', code: '40P01' }))).toBe(true);
    expect(
      isDeadlockError(new Error('outer', { cause: prismaRawQueryFailed({ kind: 'postgres', code: '40P01' }) })),
    ).toBe(true);
  });

  it('finds the deadlock in the shape the pinned pg adapter really produces', () => {
    // @prisma/adapter-pg 7.10.1 keeps the SQLSTATE in originalCode and has no `code` (mapDriverError).
    const deadlock = { originalCode: '40P01', originalMessage: 'deadlock detected', kind: 'TransactionWriteConflict' };
    expect(isDeadlockError(prismaRawQueryFailed(deadlock))).toBe(true);
    expect(isTemporaryDatabaseError(prismaRawQueryFailed(deadlock))).toBe(true);
  });

  it('does not take a serialization failure for a deadlock, though the adapter gives both the same kind', () => {
    const serialization = {
      originalCode: '40001',
      originalMessage: 'could not serialize',
      kind: 'TransactionWriteConflict',
    };
    expect(isDeadlockError(prismaRawQueryFailed(serialization))).toBe(false);
  });

  it('is false for other temporary errors', () => {
    expect(isDeadlockError(prismaRawQueryFailed({ kind: 'postgres', code: '55P03' }))).toBe(false);
    expect(isDeadlockError(new Error('Connection terminated unexpectedly'))).toBe(false);
    expect(isDeadlockError(undefined)).toBe(false);
  });
});
