import { randomUUID } from 'node:crypto';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { WorkEnvelope } from '@booking/contracts';
import { COMMANDS_EXCHANGE, WORK_QUEUES, connectBroker, declareTopology } from '@booking/messaging';
import type { Broker, BrokerLog } from '@booking/messaging';
import { connect } from 'amqplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../support/env.js';
import { killWorkers, startWorkers } from '../support/workers.js';

// Live workers would publish the same queues and re-create the topology, so they stay stopped for this file.
beforeAll(() => killWorkers());
afterAll(async () => {
  const model = await connect(env.amqpUrl);
  const channel = await model.createConfirmChannel();
  await declareTopology(channel);
  await model.close();
  await startWorkers();
});

const lines: { level: string; fields: object; message: string }[] = [];
const log: BrokerLog = {
  info: (fields, message) => lines.push({ level: 'info', fields, message }),
  warn: (fields, message) => lines.push({ level: 'warn', fields, message }),
  error: (fields, message) => lines.push({ level: 'error', fields, message }),
};

const envelope = (): WorkEnvelope => ({
  messageId: randomUUID(),
  type: 'waitlist.allocate',
  schemaVersion: 1,
  eventId: randomUUID(),
  correlationId: null,
  payload: { section: 'A' },
  createdAt: new Date().toISOString(),
});

async function until(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('connectBroker', () => {
  it('gives up on a broker that accepts the TCP connection but never answers, and tries again', async () => {
    const [host, port] = [new URL(env.amqpUrl).hostname, Number(new URL(env.amqpUrl).port)];
    let accepted = 0;
    const server = net.createServer((socket) => {
      accepted++;
      // The first connection stays silent, like a frozen broker; later ones go to the real broker.
      if (accepted === 1) return;
      const upstream = net.connect(port, host);
      socket.pipe(upstream).pipe(socket);
      socket.on('error', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const proxyPort = (server.address() as AddressInfo).port;
    const url = new URL(env.amqpUrl);
    url.hostname = '127.0.0.1';
    url.port = String(proxyPort);

    let broker: Broker | undefined;
    try {
      broker = await Promise.race([
        connectBroker({ url: url.toString(), log, connectTimeoutMs: 300 }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('still waiting after the first, silent connection')), 8000),
        ),
      ]);
      expect(accepted).toBeGreaterThanOrEqual(2);
      expect(broker.ready()).toBe(true);
    } finally {
      await broker?.close();
      server.close();
    }
  });

  it('logs the reply code and name, and no credentials, when the broker refuses the login', async () => {
    const url = new URL(env.amqpUrl);
    url.password = 'wrong-password-for-test';
    const before = lines.length;
    const stop = new AbortController();
    // It retries for ever, so the test ends it: otherwise it would go on logging into the next tests' output.
    const attempt = connectBroker({ url: url.toString(), log, connectTimeoutMs: 2000, signal: stop.signal });
    const ended = attempt.then(
      () => 'connected',
      () => 'stopped',
    );
    await until(() => lines.slice(before).some((line) => line.message === 'broker connection attempt failed'), 'a log');
    const text = JSON.stringify(lines.slice(before));
    expect(text).toContain('"code":403');
    expect(text).toContain('ACCESS-REFUSED');
    expect(text).not.toContain('wrong-password-for-test');
    expect(text).not.toContain(url.username);
    expect(text).not.toContain(url.host);

    stop.abort();
    expect(
      await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve('still retrying'), 3000))]),
    ).toBe('stopped');
    const afterStop = lines.length;
    await new Promise((resolve) => setTimeout(resolve, 1500)); // longer than the retry delay
    expect(lines.length).toBe(afterStop);
  });

  it('reports a returned publish and publishes again after the queue binding was deleted', async () => {
    const broker = await connectBroker({ url: env.amqpUrl, log });
    const admin = await connect(env.amqpUrl);
    const channel = await admin.createChannel();
    try {
      await until(() => broker.ready(), 'the publisher channel');
      expect(await broker.publisher.publish(envelope())).toBe('confirmed');
      await channel.unbindQueue(WORK_QUEUES['waitlist.allocate'], COMMANDS_EXCHANGE, 'waitlist.allocate');
      expect(await broker.publisher.publish(envelope())).toBe('returned');
      // The return reopens the publisher channel, which declares the topology again.
      await until(async () => {
        if (!broker.ready()) return false;
        return (await broker.publisher.publish(envelope()).catch(() => 'failed')) === 'confirmed';
      }, 'publishing to work again');
      expect(lines.some((line) => line.level === 'warn' && line.message.includes('returned'))).toBe(true);
    } finally {
      await admin.close();
      await broker.close();
    }
  });
  it('is not ready while the broker has blocked the connection (resource alarm), and ready again after', async () => {
    const [host, port] = [new URL(env.amqpUrl).hostname, Number(new URL(env.amqpUrl).port)];
    const clients: net.Socket[] = [];
    const server = net.createServer((socket) => {
      clients.push(socket);
      const upstream = net.connect(port, host);
      socket.pipe(upstream).pipe(socket);
      socket.on('error', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = new URL(env.amqpUrl);
    url.hostname = '127.0.0.1';
    url.port = String((server.address() as AddressInfo).port);

    // connection.blocked (class 10, method 60) with a reason, and connection.unblocked (method 61): frames on channel 0.
    const frame = (method: number, args: Buffer): Buffer => {
      const payload = Buffer.concat([Buffer.from([0, 10, 0, method]), args]);
      const header = Buffer.alloc(7);
      header.writeUInt8(1, 0);
      header.writeUInt32BE(payload.length, 3);
      return Buffer.concat([header, payload, Buffer.from([0xce])]);
    };
    const reason = Buffer.from('low on disk space');
    const blocked = frame(60, Buffer.concat([Buffer.from([reason.length]), reason]));
    const unblocked = frame(61, Buffer.alloc(0));

    const before = lines.length;
    const broker = await connectBroker({ url: url.toString(), log });
    try {
      await until(() => broker.ready(), 'the publisher channel');
      clients.at(-1)?.write(blocked);
      await until(() => !broker.ready(), 'ready() to turn false after connection.blocked');
      expect(lines.slice(before).some((line) => line.message.includes('blocked'))).toBe(true);
      clients.at(-1)?.write(unblocked);
      await until(() => broker.ready(), 'ready() to turn true after connection.unblocked');
      expect(await broker.publisher.publish(envelope())).toBe('confirmed');
    } finally {
      await broker.close();
      server.close();
    }
  });
});
