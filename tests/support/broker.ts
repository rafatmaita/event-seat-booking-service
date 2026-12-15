import { connect } from 'amqplib';
import type { ConfirmChannel, GetMessage } from 'amqplib';
import { env } from './env.js';
import { sleep } from './db.js';

export interface TestEnvelope {
  messageId: string;
  type: string;
  schemaVersion: number;
  correlationId: string | null;
  eventId: string;
  payload: unknown;
  createdAt: string;
}

/** Envelope of an outbox row, as the relay would build it. */
export const envelopeOf = (work: Record<string, any>): TestEnvelope => ({
  messageId: work.id,
  type: work.type,
  schemaVersion: work.schema_version,
  correlationId: work.correlation_id,
  eventId: work.event_id,
  payload: work.payload,
  createdAt: new Date(work.created_at).toISOString(),
});

/** Runs `use` with a confirm channel of its own, which is closed afterwards. */
export async function withChannel<T>(use: (channel: ConfirmChannel) => Promise<T>): Promise<T> {
  const connection = await connect(env.amqpUrl);
  try {
    return await use(await connection.createConfirmChannel());
  } finally {
    await connection.close().catch(() => {});
  }
}

/** Publishes as the relay does (exchange and routing key), `copies` times, and waits for the broker's confirms. */
export const publishWork = (envelope: TestEnvelope, copies = 1): Promise<void> =>
  withChannel(async (channel) => {
    for (let i = 0; i < copies; i++) {
      channel.publish('booking.commands.v1', envelope.type, Buffer.from(JSON.stringify(envelope)), {
        messageId: envelope.messageId,
        type: envelope.type,
        persistent: true,
        contentType: 'application/json',
      });
    }
    await channel.waitForConfirms();
  });

export const queueLength = (queue: string): Promise<number> =>
  withChannel(async (channel) => (await channel.checkQueue(queue)).messageCount);

/**
 * Takes the messages of `booking.dlq` that `isOwn` accepts and acknowledges them; every other message is put back as a
 * copy (same body, properties and headers) before the original is acknowledged, so a message of another run is neither
 * lost nor returned to the queue over and over (which would count towards a delivery limit). Returns the own ones.
 */
export const takeOwnDeadLetters = (isOwn: (message: GetMessage) => boolean): Promise<GetMessage[]> =>
  withChannel(async (channel) => {
    const all: GetMessage[] = [];
    for (let next = await channel.get('booking.dlq'); next; next = await channel.get('booking.dlq')) all.push(next);
    const own = all.filter(isOwn);
    for (const other of all.filter((message) => !isOwn(message))) {
      channel.publish('booking.dlx', '', other.content, { ...other.properties, persistent: true });
    }
    await channel.waitForConfirms();
    for (const message of all) channel.ack(message);
    await channel.close();
    return own;
  });

/** Waits until a dead letter with this message id is in `booking.dlq`, and removes it. */
export async function waitForDeadLetter(messageId: string, timeoutMs: number): Promise<GetMessage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [found] = await takeOwnDeadLetters((message) => message.properties.messageId === messageId);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no dead letter for message ${messageId} after ${timeoutMs} ms`);
    await sleep(250);
  }
}
