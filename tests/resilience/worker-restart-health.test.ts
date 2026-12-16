import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { sleep } from '../support/db.js';
import { restoreServices, startService, stopService, waitForStack } from '../support/services.js';

const run = promisify(execFile);
const healthOf = async (name: string): Promise<string> =>
  (await run('docker', ['compose', 'ps', '--format', '{{.Health}}', name])).stdout.trim();

afterEach(async () => {
  await restoreServices(['rabbitmq', 'worker-1', 'worker-2']);
  await waitForStack();
});

describe('a worker that restarts while RabbitMQ is away', () => {
  it('is not reported healthy on the strength of the heartbeat file of its previous process', async () => {
    await stopService('rabbitmq');
    await run('docker', ['compose', 'restart', '--no-deps', 'worker-1']);

    // Docker's first health check comes about 10 s after the start. The new process is still waiting for the broker, so
    // the old file (less than 30 s old) must be gone; with it the container would be healthy at that first check.
    const seen = new Set<string>();
    const until = Date.now() + 25_000;
    while (Date.now() < until) {
      seen.add(await healthOf('worker-1'));
      await sleep(1000);
    }
    expect([...seen]).not.toContain('healthy');

    await startService('rabbitmq');
    await startService('worker-1'); // the same worker is healthy once its relay runs
  }, 120_000);
});
