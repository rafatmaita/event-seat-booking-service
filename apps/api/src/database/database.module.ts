import { Global, Inject, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { createDatabase, createInTransaction } from '@booking/database';
import type { Database } from '@booking/database';
import { config } from '../config.js';

export const DATABASE = Symbol('DATABASE');
export const IN_TRANSACTION = Symbol('IN_TRANSACTION');

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      useFactory: () =>
        createDatabase({
          url: config.databaseUrl,
          poolSize: config.databasePoolSize,
          applicationName: config.instanceId,
        }),
    },
    { provide: IN_TRANSACTION, useFactory: createInTransaction, inject: [DATABASE] },
  ],
  exports: [DATABASE, IN_TRANSACTION],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.$disconnect();
  }
}
