import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from './generated/client.js';
import { logPoolError } from './pool-error.js';

export type Database = PrismaClient;

export interface DatabaseOptions {
  url: string;
  poolSize: number;
  applicationName: string;
}

/**
 * The three timeouts of SPEC section 4.1 are connection options, not role or server settings: the tests use the
 * same role, and T3 holds a transaction open for longer than five seconds.
 */
export function createDatabase(options: DatabaseOptions): Database {
  const pool = new pg.Pool({
    connectionString: options.url,
    max: options.poolSize,
    application_name: options.applicationName,
    idle_in_transaction_session_timeout: 5000,
    lock_timeout: 10_000,
    statement_timeout: 15_000,
    // A request waits at most 10 s for a connection and then answers 503 (SPEC section 4.1).
    connectionTimeoutMillis: 10_000,
  });
  // A dropped idle connection emits an error; unhandled, it would end the process. The pool opens a new one.
  // Only the class and code are logged, never the message.
  pool.on('error', logPoolError);
  return new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: true, onPoolError: logPoolError }) });
}
