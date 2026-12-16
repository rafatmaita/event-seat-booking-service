import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { config } from './config.js';
import { HealthController } from './health/health.controller.js';
import { deadlineInterceptor } from './http/deadline.interceptor.js';
import { ErrorFilter } from './http/error.filter.js';
import { DatabaseModule } from './database/database.module.js';
import { EventsModule } from './events/events.module.js';
import { HoldsModule } from './holds/holds.module.js';
import { MeModule } from './me/me.module.js';
import { requestIdOf } from './http/request-context.js';
import { httpLoggerOptions } from './logging.js';
import { WaitlistModule } from './waitlist/waitlist.module.js';
import { RedisModule } from './redis/redis.module.js';

@Module({
  imports: [
    LoggerModule.forRoot({
      // main.ts mounts the request logger first; this module only gives the application's own logs the request context.
      pinoHttp: httpLoggerOptions({ level: config.logLevel, instanceId: config.instanceId, requestId: requestIdOf }),
      useExisting: true,
    }),
    RedisModule,
    DatabaseModule,
    EventsModule,
    HoldsModule,
    MeModule,
    WaitlistModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ErrorFilter },
    { provide: APP_INTERCEPTOR, useValue: deadlineInterceptor() },
  ],
})
export class AppModule {}
