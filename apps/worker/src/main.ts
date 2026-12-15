import { loadWorkerConfig, loggerOptions } from '@booking/config';
import { createDatabase, createOutbox, isDeadlockError, isTemporaryDatabaseError } from '@booking/database';
import { PublishReturnedError, connectBroker, describeError, startRelay } from '@booking/messaging';
import { pino } from 'pino';
import { HEARTBEAT_FILE, startHeartbeat } from './heartbeat.js';

const config = loadWorkerConfig(process.env);
const log = pino(loggerOptions(config.logLevel, config.instanceId));

const database = createDatabase({
  url: config.databaseUrl,
  poolSize: config.databasePoolSize,
  applicationName: config.instanceId,
});

// Retries until the broker accepts AMQP connections: its health check can pass before that.
const broker = await connectBroker({ url: config.amqpUrl, log });
// The heartbeat starts after the first successful setup and is touched by the loops, also while the broker is away.
const heartbeat = startHeartbeat(HEARTBEAT_FILE);

const relay = startRelay({
  outbox: createOutbox(database),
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

let stopping: Promise<void> | undefined;
function stop(signal: string): void {
  stopping ??= (async () => {
    log.info({ signal }, 'worker stopping');
    await relay.stop();
    await broker.close();
    await database.$disconnect();
    log.info('worker stopped');
  })().catch((error: unknown) => log.error(describeError(error), 'worker did not stop cleanly'));
}
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
log.info('worker started');
