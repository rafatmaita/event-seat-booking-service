import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { WORK_QUEUES } from './topology.js';

export type Verdict = 'ack' | 'dead-letter';

/**
 * One consumer per work queue on `channel`, manual ack, `prefetch` unacknowledged messages each (quorum queues have
 * no shared limit). The verdict comes after the handler's transaction has committed: `ack` acks, `dead-letter`
 * rejects without requeue, and an exception rejects with requeue, which raises the delivery count (never `nack`).
 */
export async function startConsumers(
  channel: ConfirmChannel,
  prefetch: number,
  handle: (content: Buffer) => Promise<Verdict>,
): Promise<{ stop(): Promise<void> }> {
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

  await channel.prefetch(prefetch);
  const tags: string[] = [];
  for (const queue of Object.values(WORK_QUEUES)) {
    const { consumerTag } = await channel.consume(queue, (message) => {
      if (message === null) return; // the broker cancelled this consumer
      const running = deliver(message).finally(() => inFlight.delete(running));
      inFlight.add(running);
    });
    tags.push(consumerTag);
  }

  return {
    async stop() {
      try {
        await Promise.all(tags.map((tag) => channel.cancel(tag)));
      } catch {
        // A lost channel has stopped delivering already.
      }
      await Promise.all(inFlight);
      await channel.close().catch(() => {});
    },
  };
}
