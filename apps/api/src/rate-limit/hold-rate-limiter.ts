import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module.js';
import { RateLimiterUnavailable } from './rate-limiter-unavailable.js';
import { describeRedisFailure } from './redis-failure.js';
import { TAKE_SLOT_SCRIPT } from './take-slot.lua.js';

const LIMIT = 10;
const WINDOW_MS = 60_000;

export { RateLimiterUnavailable };

export type SlotDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

@Injectable()
export class HoldRateLimiter {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async takeSlot(userId: string, idempotencyKey: string | undefined): Promise<SlotDecision> {
    // The same key is the same request, so parallel copies share one slot.
    const member = idempotencyKey === undefined ? `u:${randomUUID()}` : `k:${idempotencyKey}`;
    let reply: unknown;
    try {
      reply = await this.redis.eval(TAKE_SLOT_SCRIPT, 1, `rate:hold:${userId}`, LIMIT, WINDOW_MS, member);
    } catch (error) {
      // The message of a Redis error can quote the key and the arguments (user id, idempotency key), so only the
      // class, a short code and the leading error word (WRONGTYPE, OOM, READONLY) are kept. The request's log line
      // writes them; this class does not log.
      throw new RateLimiterUnavailable(describeRedisFailure(error).split('\n')[0] ?? 'Error', { cause: error });
    }
    const [allowed, waitMs] = reply as [number, number];
    return allowed === 1
      ? { allowed: true }
      : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }
}
