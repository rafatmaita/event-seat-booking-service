import { Controller, Get, Inject } from '@nestjs/common';
import type { HealthResponse } from '@booking/contracts';
import type { Redis } from 'ioredis';
import { DATABASE } from '../database/database.module.js';
import type { Database } from '@booking/database';
import { REDIS } from '../redis/redis.module.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Always 200 while the process runs; the body says what is reachable (SPEC section 6). */
  @Get()
  async health(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([
      up(() => withTimeout(this.db.$queryRaw`SELECT 1`, 2000)),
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
