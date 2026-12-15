import { randomUUID } from 'node:crypto';
import type { OutboxPort, WorkEnvelope } from '@booking/contracts';
import type { Verdict } from '@booking/messaging';
import { startConsumers } from '@booking/messaging';
import { recordingFailures } from '@booking/worker';
import { connect } from 'amqplib';
import type { ChannelModel, ConfirmChannel } from 'amqplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../support/env.js';

// A classic queue that dead-letters into a queue of its own, so the test sees where each verdict sends a message.
const names = {
  work: `test.verdict.work.${randomUUID()}`,
  dlx: `test.verdict.dlx.${randomUUID()}`,
  dlq: `test.verdict.dlq.${randomUUID()}`,
};
const declare = async (channel: ConfirmChannel): Promise<void> => {
  await channel.assertExchange(names.dlx, 'fanout');
  await channel.assertQueue(names.dlq);
  await channel.bindQueue(names.dlq, names.dlx, '');
  await channel.assertQueue(names.work, { arguments: { 'x-dead-letter-exchange': names.dlx } });
};

let model: ChannelModel;
let sender: ConfirmChannel;
let consumers: { stop(): Promise<void> } | undefined;
beforeAll(async () => {
  model = await connect(env.amqpUrl);
});
beforeEach(async () => {
  sender = await model.createConfirmChannel();
  await declare(sender);
});
afterEach(async () => {
  await consumers?.stop();
  consumers = undefined;
  await sender.purgeQueue(names.work);
  await sender.purgeQueue(names.dlq);
});
afterAll(async () => {
  const channel = await model.createChannel();
  await channel.deleteQueue(names.work);
  await channel.deleteQueue(names.dlq);
  await channel.deleteExchange(names.dlx);
  await model.close();
});

async function until(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));
const count = async (queue: string) => (await sender.checkQueue(queue)).messageCount;

const envelope: WorkEnvelope = {
  messageId: randomUUID(),
  type: 'waitlist.allocate',
  schemaVersion: 1,
  eventId: 'test-event',
  correlationId: null,
  payload: { section: 'A' },
  createdAt: '2026-01-01T00:00:00.000000Z',
};

async function consume(handle: (content: Buffer) => Promise<Verdict>): Promise<void> {
  consumers = await startConsumers(await model.createConfirmChannel(), 1, handle, { queues: [names.work], declare });
  sender.sendToQueue(names.work, Buffer.from(JSON.stringify(envelope)));
  await sender.waitForConfirms();
}

describe('the verdict decides where a message goes', () => {
  it('ack removes the message and nothing else happens to it', async () => {
    let calls = 0;
    await consume(() => {
      calls++;
      return Promise.resolve('ack');
    });
    await until(() => calls === 1, 'the handler');
    await settle();
    expect([calls, await count(names.work), await count(names.dlq)]).toEqual([1, 0, 0]);
  });

  it('dead-letter rejects without requeue: the message goes to the dead-letter queue and is not retried', async () => {
    let calls = 0;
    await consume(() => {
      calls++;
      return Promise.resolve('dead-letter');
    });
    await until(async () => (await count(names.dlq)) === 1, 'the message in the dead-letter queue');
    await settle();
    expect([calls, await count(names.work), await count(names.dlq)]).toEqual([1, 0, 1]);
  });

  describe('a handler that throws', () => {
    const recorded: { messageId: string; errorClass: string }[] = [];
    const outbox: OutboxPort = {
      claimDue: () => Promise.resolve([]),
      markPublished: () => Promise.resolve(true),
      recordFailure: (messageId, errorClass) => {
        recorded.push({ messageId, errorClass });
        return Promise.resolve();
      },
    };
    const quiet = { warn: () => {}, error: () => {} };

    it('is rejected with requeue, delivered again and its error is recorded, never dead-lettered', async () => {
      let calls = 0;
      await consume(
        recordingFailures(outbox, quiet, () => {
          calls++;
          return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve('ack');
        }),
      );
      await until(() => calls === 2, 'the second delivery');
      await settle();
      expect(recorded).toEqual([{ messageId: envelope.messageId, errorClass: 'Error' }]);
      expect([await count(names.work), await count(names.dlq)]).toEqual([0, 0]);
    });
  });
});

describe('a consumer channel that closes on its own', () => {
  it('is reported, so the owner can start new consumers', async () => {
    const channel = await model.createConfirmChannel();
    let closed = 0;
    const logged: string[] = [];
    consumers = await startConsumers(channel, 1, () => Promise.resolve('ack'), {
      queues: [names.work],
      declare,
      onChannelClosed: () => closed++,
      log: { error: (_fields, message) => logged.push(message), warn: () => {} },
    });

    await channel.close(); // not through stop(): this is what a broker or protocol error would do

    await until(() => closed === 1, 'the close to be reported');
    expect(logged).toEqual(['the consumer channel closed, new consumers are needed']);
  });

  it('is not reported when stop() closed it', async () => {
    let closed = 0;
    const started = await startConsumers(await model.createConfirmChannel(), 1, () => Promise.resolve('ack'), {
      queues: [names.work],
      declare,
      onChannelClosed: () => closed++,
    });
    await started.stop();
    await settle();
    expect(closed).toBe(0);
  });
});
