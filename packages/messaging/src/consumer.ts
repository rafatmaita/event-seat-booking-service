import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { setTimeout as sleep } from 'node:timers/promises';
import { describeError } from './safe-error.js';
import { WORK_QUEUES, declareTopology } from './topology.js';

export type Verdict = 'ack' | 'dead-letter';

export interface ConsumerOptions {
  /** Queues to consume; the work queues unless a test brings its own. */
  queues?: readonly string[];
  /** Recreates what a cancelled consumer needs (its queue) before it subscribes again. */
  declare?: (channel: ConfirmChannel) => Promise<void>;
  /** Wait between attempts to subscribe again after the broker cancelled a consumer. */
  resubscribeDelayMs?: number;
  /**
   * Called when the channel closes without `stop()` after `startConsumers` has resolved; the caller must open a new
   * channel and start consumers on it. A channel that closes while `startConsumers` is still running (a consume on a
   * missing queue, say) is reported only by that call rejecting, never here, so the caller has one signal to act on.
   */
  onChannelClosed?: () => void;
  log?: {
    info?(fields: object, message: string): void;
    error(fields: object, message: string): void;
    warn(fields: object, message: string): void;
  };
}

/**
 * One consumer per work queue on `channel`, manual ack, `prefetch` unacknowledged messages each (quorum queues have
 * no shared limit). The verdict comes after the handler's transaction has committed: `ack` acks, `dead-letter`
 * rejects without requeue, and an exception rejects with requeue, which raises the delivery count (never `nack`).
 */
export async function startConsumers(
  channel: ConfirmChannel,
  prefetch: number,
  handle: (content: Buffer) => Promise<Verdict>,
  options: ConsumerOptions = {},
): Promise<{ stop(): Promise<void> }> {
  const {
    queues = Object.values(WORK_QUEUES),
    declare = declareTopology,
    resubscribeDelayMs = 1000,
    onChannelClosed,
    log,
  } = options;
  const inFlight = new Set<Promise<void>>();

  const deliver = async (message: ConsumeMessage): Promise<void> => {
    let verdict: Verdict | 'retry';
    try {
      verdict = await handle(message.content);
    } catch {
      verdict = 'retry';
    }
    try {
      if (verdict === 'ack') channel.ack(message);
      else channel.reject(message, verdict === 'retry');
    } catch {
      // The channel is gone. The broker returns the message, and `completed_at` makes the repeat harmless.
    }
  };

  let stopping = false;
  let channelOpen = true;
  let started = false;
  // Without a listener an 'error' event would throw and end the process. The close event follows it.
  channel.on('error', (error: Error) => log?.warn(describeError(error), 'consumer channel error'));
  channel.once('close', () => {
    channelOpen = false;
    if (stopping || !started) return;
    log?.error({}, 'the consumer channel closed, new consumers are needed');
    onChannelClosed?.();
  });
  const tags = new Map<string, string>();

  const subscribe = async (queue: string): Promise<void> => {
    const { consumerTag } = await channel.consume(queue, (message) => {
      if (message === null) {
        // The broker cancelled this consumer (the queue was deleted, say). Nothing else would bring it back.
        tags.delete(queue);
        if (stopping) return;
        log?.error({ queue }, 'the broker cancelled a consumer, subscribing again');
        resubscribe(queue).catch((error: unknown) => log?.error(describeError(error), 'could not resubscribe'));
        return;
      }
      const running = deliver(message).finally(() => inFlight.delete(running));
      inFlight.add(running);
    });
    tags.set(queue, consumerTag);
  };

  // Declaring again is safe, and a consume on a missing queue would close the channel, so the queue comes first.
  const resubscribe = async (queue: string): Promise<void> => {
    while (!stopping && channelOpen && !tags.has(queue)) {
      await sleep(resubscribeDelayMs);
      if (stopping || !channelOpen) return;
      try {
        await declare(channel);
        await subscribe(queue);
        log?.info?.({ queue }, 'subscribed again');
      } catch (error) {
        log?.warn(describeError(error), 'could not subscribe again, will retry');
      }
    }
  };

  try {
    await channel.prefetch(prefetch);
    for (const queue of queues) await subscribe(queue);
    if (!channelOpen) throw new Error('the consumer channel closed while the consumers were starting');
  } catch (error) {
    // Nothing is running yet that anyone could stop, so the channel must not stay behind with half a set of consumers.
    stopping = true;
    await channel.close().catch(() => {});
    throw error;
  }
  started = true;

  return {
    async stop() {
      stopping = true;
      try {
        await Promise.all([...tags.values()].map((tag) => channel.cancel(tag)));
      } catch {
        // A lost channel has stopped delivering already.
      }
      await Promise.all(inFlight);
      await channel.close().catch(() => {});
    },
  };
}
