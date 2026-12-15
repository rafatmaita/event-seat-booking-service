import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { loggerOptions } from '@booking/config';
import { LoggerModule } from 'nestjs-pino';
import { config } from './config.js';
import { HealthController } from './health/health.controller.js';
import { ErrorFilter } from './http/error.filter.js';
import { DatabaseModule } from './database/database.module.js';
import { EventsModule } from './events/events.module.js';
import { HoldsModule } from './holds/holds.module.js';
import { MeModule } from './me/me.module.js';
import { requestIdOf } from './http/request-context.js';
import { WaitlistModule } from './waitlist/waitlist.module.js';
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
    HoldsModule,
    MeModule,
    WaitlistModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ErrorFilter }],
})
export class AppModule {}
