import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sleep } from './db.js';

const run = promisify(execFile);

/** Every line the two API instances wrote in the last two minutes that names this request id. */
export async function apiLinesOf(requestId: string): Promise<string[]> {
  await sleep(500); // the logger writes synchronously; this only leaves time for the container log to pick it up
  const { stdout } = await run('docker', ['compose', 'logs', 'api-1', 'api-2', '--no-log-prefix', '--since', '2m'], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout.split('\n').filter((line) => line.includes(requestId));
}
