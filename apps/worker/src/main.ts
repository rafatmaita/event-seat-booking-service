import { setTimeout as sleep } from 'node:timers/promises';
import { loadWorkerConfig, loggerOptions } from '@booking/config';
import {
  createDatabase,
  createInTransaction,
  createOutbox,
  isDeadlockError,
  isTemporaryDatabaseError,
} from '@booking/database';
import { PublishReturnedError, connectBroker, describeError, startRelay } from '@booking/messaging';
import { pino } from 'pino';
import { superviseConsumers } from './consumers.js';
import { handleDelivery, recordingFailures } from './handle-delivery.js';
import { handlers } from './handlers.js';
import { HEARTBEAT_FILE, clearHeartbeat, startHeartbeat } from './heartbeat.js';
import { startCleanUp, startReconciler } from './loops.js';

/**
 * Fixed by SPEC section 5, not a setting. Two queues with 3 each use at most 6 of the 8 connections. The relay and the reconciler take one at a time, so
 * under full load the hourly clean-up may wait a moment for a free connection.
 */
const PREFETCH = 3;
/** On SIGTERM, how long handlers in hand may take before the worker closes anyway. */
const DRAIN_LIMIT_MS = 20_000;

const config = loadWorkerConfig(process.env);
const log = pino(loggerOptions(config.logLevel, config.instanceId));

const database = createDatabase({
  url: config.databaseUrl,
  poolSize: config.databasePoolSize,
  applicationName: config.instanceId,
});

const outbox = createOutbox(database, log);
const inTransaction = createInTransaction(database);
const handle = recordingFailures(outbox, log, (content) => handleDelivery(inTransaction, handlers, content, log));

const consumers = superviseConsumers(PREFETCH, handle, log);

clearHeartbeat(HEARTBEAT_FILE, log);

// Retries until the broker accepts AMQP connections: its health check can pass before that.
const broker = await connectBroker({ url: config.amqpUrl, log, onConnection: consumers.onConnection });
// The heartbeat starts after the first successful setup and is touched by the relay loop only, also while the broker is
// away. The reconciler and clean-up must not touch it: they would keep a worker with a stuck relay looking healthy.
const heartbeat = startHeartbeat(HEARTBEAT_FILE, log);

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

/** Runs one stop step. A step that fails or takes too long is logged and the next one still runs. */
async function step(name: string, work: () => Promise<unknown>, limitMs?: number): Promise<void> {
  const timer = limitMs === undefined ? undefined : new AbortController();
  const limit =
    limitMs === undefined
      ? []
      : [
          sleep(limitMs, undefined, { signal: timer?.signal }).then(() => {
            log.warn({ step: name, limitMs }, 'stop step took too long, going on without it');
          }),
        ];
  try {
    await Promise.race([work(), ...limit]);
  } catch (error) {
    log.error({ step: name, ...describeError(error) }, 'stop step failed, going on');
  } finally {
    timer?.abort();
  }
}

let stopping: Promise<void> | undefined;
function stop(signal: string): void {
  stopping ??= (async () => {
    log.info({ signal }, 'worker stopping');
    // No new messages; the handlers in hand, also those of older connections, finish and are acknowledged first.
    await step('consumers', () => consumers.stop(), DRAIN_LIMIT_MS);
    await step('relay', () => relay.stop());
    await step('loops', () => Promise.all([reconciler.stop(), cleanUp.stop()]));
    await step('broker', () => broker.close());
    await step('database', () => database.$disconnect());
    log.info('worker stopped');
  })();
}
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
log.info('worker started');
