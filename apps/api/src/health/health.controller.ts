import { Controller, Get, Inject } from '@nestjs/common';
import type { HealthResponse } from '@booking/contracts';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { config } from '../config.js';
import { REDIS } from '../redis/redis.module.js';

export const HEALTH_POOL = Symbol('HEALTH_POOL');

/** One connection of its own, so a busy booking pool cannot make the health check lie. D01 replaces it. */
export const healthPoolProvider = {
  provide: HEALTH_POOL,
  useFactory: () => {
    const pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 1,
      connectionTimeoutMillis: 2000,
      query_timeout: 2000,
    });
    pool.on('error', () => undefined); // an idle connection that dropped; the next check opens a new one
    return pool;
  },
};

@Controller('health')
export class HealthController {
  constructor(
    @Inject(HEALTH_POOL) private readonly pool: pg.Pool,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Always 200 while the process runs; the body says what is reachable (SPEC section 6). */
  @Get()
  async health(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([
      up(() => this.pool.query('SELECT 1')),
      up(() => withTimeout(this.redis.ping(), 2000)),
    ]);
    return { status: database === 'up' && redis === 'up' ? 'ok' : 'degraded', database, redis };
  }
}

async function up(check: () => Promise<unknown>): Promise<'up' | 'down'> {
  try {
    await check();
    return 'up';
  } catch {
    return 'down';
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref()),
  ]);
}
