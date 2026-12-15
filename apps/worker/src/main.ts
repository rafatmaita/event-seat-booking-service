import { loadWorkerConfig, loggerOptions } from '@booking/config';
import {
  createDatabase,
  createInTransaction,
  createOutbox,
  isDeadlockError,
  isTemporaryDatabaseError,
} from '@booking/database';
import { PublishReturnedError, connectBroker, describeError, startConsumers, startRelay } from '@booking/messaging';
import { pino } from 'pino';
import { handleDelivery, recordingFailures } from './handle-delivery.js';
import { handlers } from './handlers.js';
import { HEARTBEAT_FILE, startHeartbeat } from './heartbeat.js';
import { startCleanUp, startReconciler } from './loops.js';

/** Two queues with 3 each use at most 6 of the 8 connections; the relay and the reconciler keep the rest. */
const PREFETCH = 3;

const config = loadWorkerConfig(process.env);
const log = pino(loggerOptions(config.logLevel, config.instanceId));

const database = createDatabase({
  url: config.databaseUrl,
  poolSize: config.databasePoolSize,
  applicationName: config.instanceId,
});

const outbox = createOutbox(database);
const inTransaction = createInTransaction(database);
const handle = recordingFailures(outbox, log, (content) => handleDelivery(inTransaction, handlers, content, log));

// Consumers get their own channel, so a repair of the publisher channel cannot take their messages with it. After a
// reconnect the old consumers are gone with their connection, and these replace them.
let consumers: { stop(): Promise<void> } | undefined;

// Retries until the broker accepts AMQP connections: its health check can pass before that.
const broker = await connectBroker({
  url: config.amqpUrl,
  log,
  onConnection: async (connection) => {
    consumers = await startConsumers(await connection.createConfirmChannel(), PREFETCH, handle, { log });
  },
});
// The heartbeat starts after the first successful setup and is touched by the relay loop only, also while the broker is
// away. The reconciler and clean-up must not touch it: they would keep a worker with a stuck relay looking healthy.
const heartbeat = startHeartbeat(HEARTBEAT_FILE);

const relay = startRelay({
  outbox,
  publisher: broker.publisher,
  brokerReady: broker.ready,
  beat: heartbeat.beat,
  onError: (error) => {
    if (error instanceof PublishReturnedError) {
      // Nobody could route the message: a queue or binding is missing. It is retried, but someone must look.
      log.error({ messageId: error.messageId, type: error.type }, 'publish returned: no queue is bound for it');
    } else if (isDeadlockError(error)) {
      // A deadlock cannot happen by design (SPEC section 4.1), so it is loud; other temporary failures are not bugs.
      log.error(describeError(error), 'relay hit a deadlock');
    } else if (isTemporaryDatabaseError(error)) {
      log.warn(describeError(error), 'relay round failed, will retry');
    } else {
      log.error(describeError(error), 'relay round failed');
    }
  },
});

const reconciler = startReconciler(database, log);
const cleanUp = startCleanUp(database, log);

let stopping: Promise<void> | undefined;
function stop(signal: string): void {
  stopping ??= (async () => {
    log.info({ signal }, 'worker stopping');
    await consumers?.stop(); // no new messages, the ones in hand finish and are acknowledged first
    await relay.stop();
    await Promise.all([reconciler.stop(), cleanUp.stop()]);
    await broker.close();
    await database.$disconnect();
    log.info('worker stopped');
  })().catch((error: unknown) => log.error(describeError(error), 'worker did not stop cleanly'));
}
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
log.info('worker started');
