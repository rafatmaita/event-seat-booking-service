import { randomUUID } from 'node:crypto';
import { startConsumers } from '@booking/messaging';
import { connect } from 'amqplib';
import type { ChannelModel, ConfirmChannel } from 'amqplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../support/env.js';

const queue = `test.consumer.${randomUUID()}`;
const declare = async (channel: ConfirmChannel): Promise<void> => {
  await channel.assertQueue(queue, { durable: true });
};

let model: ChannelModel;
beforeAll(async () => {
  model = await connect(env.amqpUrl);
});
afterAll(async () => {
  const channel = await model.createChannel();
  await channel.deleteQueue(queue);
  await model.close();
});

async function until(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('startConsumers', () => {
  it('subscribes again after the broker cancels a consumer because its queue was deleted', async () => {
    const handled: string[] = [];
    const errors: string[] = [];
    const channel = await model.createConfirmChannel();
    await declare(channel);
    const consumers = await startConsumers(
      channel,
      1,
      (content) => {
        handled.push(content.toString());
        return Promise.resolve('ack');
      },
      {
        queues: [queue],
        declare,
        resubscribeDelayMs: 100,
        log: { error: (_f, message) => errors.push(message), warn: () => {} },
      },
    );
    const sender = await model.createChannel();
    try {
      sender.sendToQueue(queue, Buffer.from('before'));
      await until(() => handled.length === 1, 'the first message');

      await sender.deleteQueue(queue);
      await until(() => errors.length > 0, 'the cancel to be noticed');

      // The consumer declares the queue again before it subscribes; a message sent after that must be handled.
      let after = false;
      await until(() => {
        if (!after) {
          after = true;
          model
            .createChannel()
            .then(async (probe) => {
              probe.on('error', () => {}); // a 404 closes the probe channel and is expected
              const { consumerCount } = await probe.checkQueue(queue);
              await probe.close();
              if (consumerCount === 0) after = false;
              else sender.sendToQueue(queue, Buffer.from('after'));
            })
            .catch(() => {
              after = false; // the queue does not exist yet; the failed check closed only its own channel
            });
        }
        return handled.includes('after');
      }, 'a message after the cancel');
      expect(handled).toEqual(['before', 'after']);
    } finally {
      await consumers.stop();
    }
  });
});
