import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from './env.js';
import { killWorkers } from './workers.js';

const run = promisify(execFile);
// Always this project's Compose project: the working directory is the repository root.
const compose = async (...args: string[]): Promise<void> => void (await run('docker', ['compose', ...args]));

export const stopService = (name: string): Promise<void> => compose('stop', name);
const healthOf = async (name: string): Promise<string> =>
  (await run('docker', ['compose', 'ps', '--format', '{{.Health}}', name])).stdout.trim();

/**
 * Starts one service without touching its dependencies and returns when its health check passes. Docker marks a paused
 * container unhealthy (seen with `docker inspect` on a worker) and only the next health check after the unpause, up to
 * 10 s later, clears it; `--wait` fails at once on that status, so then the status is polled instead.
 */
export async function startService(name: string): Promise<void> {
  try {
    await compose('up', '-d', '--no-deps', '--wait', name);
  } catch (error) {
    const deadline = Date.now() + 90_000;
    while ((await healthOf(name)) !== 'healthy') {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
export const pauseServices = (names: string[]): Promise<void> => compose('pause', ...names);
export const unpauseServices = (names: string[]): Promise<void> => compose('unpause', ...names);

/** A real crash of both workers: SIGKILL gives the process no chance to clean up. */
export const killBothWorkers = (): Promise<void> => killWorkers().then(() => undefined);

let workerContainers: string[] | undefined;
const workerIds = async (): Promise<string[]> =>
  (workerContainers ??= (await run('docker', ['compose', 'ps', '-q', ...env.workers])).stdout.trim().split('\n'));
/**
 * The same crash, but quicker: `docker kill` on the containers' ids, found once, instead of a `docker compose` call
 * that takes a good second to start. The ids are this project's two worker containers and nothing else.
 */
export async function killBothWorkersFast(): Promise<void> {
  await run('docker', ['kill', '-s', 'SIGKILL', ...(await workerIds())]);
}
/**
 * When each worker container really stopped, in epoch ms on the clock of the Docker daemon (`State.FinishedAt`). That
 * is the moment the kill took effect, not the moment `docker kill` returned.
 */
export async function workerDeathTimes(): Promise<number[]> {
  const out = await run('docker', ['inspect', '-f', '{{.State.FinishedAt}}', ...(await workerIds())]);
  // RFC 3339 with nanoseconds; milliseconds are enough, and Date.parse needs at most three fraction digits.
  return out.stdout
    .trim()
    .split('\n')
    .map((stamp) => Date.parse(stamp.replace(/(\.\d{3})\d*Z$/, '$1Z')));
}
/** Starts both workers and returns at once, without waiting for them to be healthy. */
export const startBothWorkersNow = (): Promise<void> => compose('up', '-d', '--no-deps', ...env.workers);
export const startBothWorkers = async (): Promise<void> => {
  for (const name of env.workers) await startService(name);
};

/** For `afterAll`: whatever a failed test left paused, killed or stopped is running again. */
export async function restoreWorkers(): Promise<void> {
  await unpauseServices(env.workers).catch(() => {}); // fails when nothing is paused
  await startBothWorkers();
}
