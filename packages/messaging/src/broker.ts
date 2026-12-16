import { setTimeout as sleep } from 'node:timers/promises';
import type { WorkEnvelope } from '@booking/contracts';
import { connect } from 'amqplib';
import type { ChannelModel, ConfirmChannel, Message } from 'amqplib';
import { describeError } from './safe-error.js';
import type { Publisher } from './relay.js';
import { COMMANDS_EXCHANGE, declareTopology } from './topology.js';

export const CONFIRM_TIMEOUT_MS = 5000;
export const HEARTBEAT_SECONDS = 15;
const REOPEN_DELAY_MS = 1000;
export const CONNECT_TIMEOUT_MS = 10_000;

/** The few logger methods used here, so this package needs no logging library. */
export interface BrokerLog {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

export interface BrokerOptions {
  url: string;
  log: BrokerLog;
  /** Limit for the TCP connect and the AMQP handshake of one attempt; a longer one fails and is retried. */
  connectTimeoutMs?: number;
  /** Runs after the topology exists, on the first connection and after every reconnect (E02 starts consumers here). */
  onConnection?: (connection: ChannelModel) => Promise<void>;
  /** Aborting closes the connection and ends the retries; a `connectBroker` that is still waiting then rejects. */
  signal?: AbortSignal;
}

export interface Broker {
  publisher: Publisher;
  /** True while the publisher channel is open and the broker has not blocked the connection; false during an outage. */
  ready: () => boolean;
  close: () => Promise<void>;
}

/** AMQP heartbeat of 15 s (docs/RABBITMQ_DESIGN.md section 8), unless the URL already names one. */
export function withHeartbeat(url: string): string {
  const parsed = new URL(url);
  if (!parsed.searchParams.has('heartbeat')) parsed.searchParams.set('heartbeat', String(HEARTBEAT_SECONDS));
  return parsed.toString();
}

/**
 * Connects, retrying for as long as it takes: the broker's health check can pass before it accepts AMQP
 * connections, and it can go away later. After a loss amqplib reconnects and runs `setup` again, which recreates
 * the topology and the channel. Resolves after the first successful setup.
 */
export async function connectBroker(options: BrokerOptions): Promise<Broker> {
  const { url, log, onConnection, signal, connectTimeoutMs = CONNECT_TIMEOUT_MS } = options;
  let channel: ConfirmChannel | null = null;
  let current: ChannelModel | null = null;
  let closing = false;
  // Set while the broker has blocked this connection because of a resource alarm (disk or memory): it stops reading, so
  // a publish would only sit in a buffer until the confirm times out, and the lease of its row would be used up.
  let blocked = false;
  const returned = new Set<string>();

  // One channel declares the topology and publishes. If it closes while the connection lives (a protocol error, say),
  // this opens another: nothing may stop silently.
  const openPublisher = async (model: ChannelModel): Promise<void> => {
    const opened = await model.createConfirmChannel();
    opened.on('error', (error: Error) => log.warn(describeError(error), 'publisher channel error'));
    opened.on('return', (message: Message) => {
      const id: unknown = message.properties.messageId;
      if (typeof id === 'string') returned.add(id);
    });
    opened.on('close', () => {
      // A channel that never became the active one is a failed setup: amqplib retries the whole setup.
      if (channel !== opened) return;
      channel = null;
      if (closing || current !== model) return;
      log.warn({}, 'publisher channel closed, opening another');
      reopenPublisher(model).catch((error: unknown) => log.error(describeError(error), 'reopening the channel failed'));
    });
    await declareTopology(opened);
    channel = opened;
  };

  const reopenPublisher = async (model: ChannelModel): Promise<void> => {
    while (!closing && current === model && channel === null) {
      await sleep(REOPEN_DELAY_MS);
      if (closing || current !== model || channel !== null) return;
      try {
        await openPublisher(model);
      } catch (error) {
        log.warn(describeError(error), 'could not reopen the publisher channel');
      }
    }
  };

  const repairTopology = (suspect: ConfirmChannel): void => {
    if (channel !== suspect) return;
    log.warn({}, 'a publish was returned, reopening the publisher channel to redeclare the topology');
    suspect.close().catch(() => {
      // Already closing: the close handler takes it from here.
    });
  };

  const setup = async (model: ChannelModel): Promise<void> => {
    current = model;
    channel = null;
    await openPublisher(model);
    await onConnection?.(model);
  };

  // The socket timeout bounds connect and handshake (AMQP heartbeats only start once the connection is tuned) and
  // amqplib switches it off when the connection is open. Without it a silent broker would hang an attempt for ever.
  const connection = await connect(withHeartbeat(url), {
    timeout: connectTimeoutMs,
    recovery: {
      waitForConnect: false,
      initialDelay: 200,
      maxDelay: 5000,
      setup,
    },
  });
  connection.on('error', (error: Error) => log.warn(describeError(error), 'broker connection error'));
  connection.on('handler-error', (error: Error) => log.error(describeError(error), 'broker handler error'));
  connection.on('connect-failed', (error: Error) => log.warn(describeError(error), 'broker connection attempt failed'));
  connection.on('reconnect-failed', (error: Error) => log.error(describeError(error), 'broker reconnecting gave up'));
  connection.on('blocked', (reason: unknown) => {
    blocked = true;
    log.warn(
      { reason: typeof reason === 'string' ? reason : undefined },
      'broker blocked the connection, not publishing',
    );
  });
  connection.on('unblocked', () => {
    blocked = false;
    log.info({}, 'broker unblocked the connection');
  });
  connection.on('disconnect', (error: Error) => {
    current = null;
    channel = null;
    blocked = false; // a new connection starts unblocked; the broker sends a new notice if the alarm is still on
    log.warn(describeError(error), 'broker connection lost, reconnecting');
  });
  connection.on('connect', () => log.info({}, 'broker connected'));
  // An abort is a deliberate close, like `close()`: without `closing` the publisher channel's close event would start a
  // reopen loop on the closed connection that logs every second and keeps the process from ending.
  const abort = (): Promise<void> => {
    closing = true;
    return connection.close().catch(() => {});
  };
  signal?.addEventListener('abort', () => void abort(), { once: true });
  if (signal?.aborted) await abort();
  await connection.waitForConnect();

  const publish = (envelope: WorkEnvelope): Promise<'confirmed' | 'returned'> => {
    const active = channel;
    if (!active) return Promise.reject(new Error('the broker connection is down'));
    return new Promise((resolve, reject) => {
      // A confirm that never comes must not hold the relay for ever.
      const timer = setTimeout(() => {
        returned.delete(envelope.messageId);
        reject(new Error('the broker did not confirm in time'));
      }, CONFIRM_TIMEOUT_MS);
      active.publish(
        COMMANDS_EXCHANGE,
        envelope.type,
        Buffer.from(JSON.stringify(envelope)),
        {
          persistent: true,
          mandatory: true,
          contentType: 'application/json',
          messageId: envelope.messageId,
          type: envelope.type,
          ...(envelope.correlationId === null ? {} : { correlationId: envelope.correlationId }),
        },
        (error) => {
          clearTimeout(timer);
          // The broker sends basic.return before the confirm, so by now we know whether it was routed.
          const wasReturned = returned.delete(envelope.messageId);
          if (error) reject(error instanceof Error ? error : new Error('the broker did not confirm'));
          else {
            // A return does not close the channel, so the topology would never be declared again: a deleted queue or
            // binding would swallow every message for ever. Closing the channel runs the reopen path, which redeclares it.
            if (wasReturned) repairTopology(active);
            resolve(wasReturned ? 'returned' : 'confirmed');
          }
        },
      );
    });
  };

  return {
    publisher: { publish },
    ready: () => channel !== null && !blocked,
    async close() {
      closing = true;
      await connection.close();
    },
  };
}
