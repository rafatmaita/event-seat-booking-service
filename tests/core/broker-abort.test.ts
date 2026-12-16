import { connectBroker } from '@booking/messaging';
import type { BrokerLog } from '@booking/messaging';
import { describe, expect, it } from 'vitest';
import { env } from '../support/env.js';

const until = async (condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe('connectBroker: an aborted connection', () => {
  it('counts as closing, so the publisher channel is not reopened and nothing keeps running', async () => {
    const lines: string[] = [];
    const note = (_fields: object, message: string): void => void lines.push(message);
    const log: BrokerLog = { info: note, warn: note, error: note };
    const stop = new AbortController();
    const broker = await connectBroker({ url: env.amqpUrl, log, signal: stop.signal });
    await until(() => broker.ready(), 'the publisher channel');

    stop.abort();
    await until(() => !broker.ready(), 'the abort to close the channel');
    // The reopen loop wakes up after one second; two seconds leave room for it to try and to log.
    await new Promise((resolve) => setTimeout(resolve, 2500));

    expect(lines.filter((line) => /reopen/i.test(line) || /opening another/.test(line))).toEqual([]);
    await broker.close(); // a close after an abort stays harmless
  });
});
