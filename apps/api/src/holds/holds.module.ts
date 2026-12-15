import { Module } from '@nestjs/common';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { HoldsController } from './holds.controller.js';

@Module({ imports: [RateLimitModule], controllers: [HoldsController] })
export class HoldsModule {}
