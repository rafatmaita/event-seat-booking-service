import { randomUUID } from 'node:crypto';
import { COMMANDS_EXCHANGE, WORK_QUEUES } from '@booking/messaging';
import { superviseConsumers } from '@booking/worker';
import { connect } from 'amqplib';
import type { ChannelModel, ConfirmChannel } from 'amqplib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

// Live workers consume the same queues, so they stay stopped while these tests count consumers.
beforeAll(() => killWorkers());
afterAll(() => startWorkers());

const queue = WORK_QUEUES['waitlist.allocate'];
const log = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Parameters<typeof superviseConsumers>[2];

let admin: ChannelModel;
let connection: ChannelModel;
let supervisor: ReturnType<typeof superviseConsumers> | undefined;
const opened: ConfirmChannel[] = []; // every channel the supervisor asked for, oldest first

beforeAll(async () => {
  admin = await connect(env.amqpUrl);
});
afterEach(async () => {
  await supervisor?.stop();
  supervisor = undefined;
  await connection?.close().catch(() => {});
  const channel = await admin.createConfirmChannel();
  await channel.purgeQueue(queue);
  await channel.close();
  opened.length = 0;
});
afterAll(() => admin.close());

async function until(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function consumerCounts(): Promise<number[]> {
  const channel = await admin.createChannel();
  try {
    return await Promise.all(
      Object.values(WORK_QUEUES).map(async (name) => (await channel.checkQueue(name)).consumerCount),
    );
  } finally {
    await channel.close().catch(() => {});
  }
}

/** A connection whose n-th consumer channel (counted from 1) is changed by `change`, e.g. to fail its consume. */
async function connectWith(change: (attempt: number, channel: ConfirmChannel) => void): Promise<ChannelModel> {
  const real = await connect(env.amqpUrl);
  const create = real.createConfirmChannel.bind(real);
  real.createConfirmChannel = async () => {
    const channel = await create();
    opened.push(channel);
    change(opened.length, channel);
    return channel;
  };
  return real;
}

/** Makes `consume` ask for a queue that does not exist: the broker answers 404 and closes the channel. */
function failConsume(channel: ConfirmChannel): void {
  const consume = channel.consume.bind(channel);
  channel.consume = (_queue, onMessage, options) => consume(`missing.${randomUUID()}`, onMessage, options);
}

async function publish(): Promise<void> {
  const channel = await admin.createConfirmChannel();
  channel.sendToQueue(queue, Buffer.from(JSON.stringify({ n: randomUUID() })));
  await channel.waitForConfirms();
  await channel.close();
}

describe('superviseConsumers', () => {
  it('starts one new set of consumers on a new channel when the consumer channel closes, and it delivers', async () => {
    const seen: string[] = [];
    connection = await connectWith(() => {});
    supervisor = superviseConsumers(
      4,
      (content) => {
        seen.push(content.toString());
        return Promise.resolve('ack');
      },
      log,
      { reopenDelayMs: 100 },
    );
    await supervisor.onConnection(connection);
    expect(await consumerCounts()).toEqual([1, 1]);

    await opened[0]!.close(); // not through stop(): what a protocol error would do

    await until(() => opened.length === 2, 'a second channel');
    await until(async () => (await consumerCounts()).every((count) => count === 1), 'one set on the new channel');
    await publish();
    await until(() => seen.length === 1, 'a delivery on the new set');
    expect(await consumerCounts()).toEqual([1, 1]);
  });

  it('leaves exactly one set after a first reopen that fails with a channel error', async () => {
    // Attempt 1 is the first start, attempt 2 the reopen that fails and closes its channel, attempt 3 works.
    connection = await connectWith((attempt, channel) => {
      if (attempt === 2) failConsume(channel);
    });
    supervisor = superviseConsumers(4, () => Promise.resolve('ack'), log, { reopenDelayMs: 100 });
    await supervisor.onConnection(connection);

    await opened[0]!.close();

    await until(() => opened.length >= 3, 'the third channel');
    await sleep(1000); // time in which a second, parallel retry loop would have opened more channels
    expect(opened).toHaveLength(3);
    expect(await consumerCounts()).toEqual([1, 1]);
  });

  it('stop() leaves no consumer, also after a failed reopen', async () => {
    connection = await connectWith((attempt, channel) => {
      if (attempt === 2) failConsume(channel);
    });
    supervisor = superviseConsumers(4, () => Promise.resolve('ack'), log, { reopenDelayMs: 100 });
    await supervisor.onConnection(connection);
    await opened[0]!.close();
    await until(() => opened.length >= 3, 'the third channel');

    await supervisor.stop();
    supervisor = undefined;

    expect(await consumerCounts()).toEqual([0, 0]);
    await sleep(500);
    expect(opened).toHaveLength(3);
  });

  it('a declare that fails closes only its own channel: the connection and a publisher channel stay alive', async () => {
    // Attempt 1 is the publisher's channel, attempt 2 the supervisor's: its declare is refused by the broker.
    connection = await connectWith((attempt, channel) => {
      if (attempt !== 2) return;
      const assertExchange = channel.assertExchange.bind(channel);
      // The exchange exists as a direct one, so asking for a fanout closes this channel with PRECONDITION_FAILED.
      channel.assertExchange = (_name, _type, options) => assertExchange(COMMANDS_EXCHANGE, 'fanout', options);
    });
    const publisher = await connection.createConfirmChannel();
    supervisor = superviseConsumers(4, () => Promise.resolve('ack'), log, { reopenDelayMs: 100 });

    await expect(supervisor.onConnection(connection)).rejects.toThrow();
    await sleep(300); // an 'error' event with no listener would end the process in this time

    expect(opened[1]!.connection).toBe(opened[0]!.connection);
    publisher.sendToQueue(queue, Buffer.from(JSON.stringify({ n: randomUUID() })));
    await publisher.waitForConfirms();
    const other = await connection.createChannel();
    expect((await other.checkQueue(queue)).messageCount).toBe(1);
    await other.close();
    expect(await consumerCounts()).toEqual([0, 0]);
  });
});
