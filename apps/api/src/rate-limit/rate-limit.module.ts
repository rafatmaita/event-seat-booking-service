import { Module } from '@nestjs/common';
import { HoldRateLimiter } from './hold-rate-limiter.js';

@Module({ providers: [HoldRateLimiter], exports: [HoldRateLimiter] })
export class RateLimitModule {}
