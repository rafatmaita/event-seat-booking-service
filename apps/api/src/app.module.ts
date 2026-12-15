import { Inject, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { loggerOptions } from '@booking/config';
import { LoggerModule } from 'nestjs-pino';
import type pg from 'pg';
import { config } from './config.js';
import { HEALTH_POOL, HealthController, healthPoolProvider } from './health/health.controller.js';
import { ErrorFilter } from './http/error.filter.js';
import { DatabaseModule } from './database/database.module.js';
import { EventsModule } from './events/events.module.js';
import { requestIdOf } from './http/request-context.js';
import { RedisModule } from './redis/redis.module.js';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        ...loggerOptions(config.logLevel, config.instanceId),
        genReqId: requestIdOf,
        autoLogging: { ignore: (req) => req.url === '/health' },
      },
    }),
    RedisModule,
    DatabaseModule,
    EventsModule,
  ],
  controllers: [HealthController],
  providers: [healthPoolProvider, { provide: APP_FILTER, useClass: ErrorFilter }],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(HEALTH_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
