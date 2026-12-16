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

/** Every service of this project that a test may stop, pause or kill, in the order they must be started. */
export const ALL_SERVICES = ['postgres', 'redis', 'rabbitmq', 'api-1', 'api-2', 'worker-1', 'worker-2', 'gateway'];

/**
 * For `afterEach` and `finally`: each named service is unpaused and started on its own, so a service that cannot be
 * restored does not keep the others from being restored. Fails at the end, naming every service that did not come back.
 */
export async function restoreServices(names: string[] = ALL_SERVICES): Promise<void> {
  const failed: string[] = [];
  for (const name of names) {
    await unpauseServices([name]).catch(() => {}); // fails when the service is not paused
    try {
      await startService(name);
    } catch (error) {
      failed.push(`${name}: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  if (failed.length > 0) throw new Error(`could not restore ${failed.join('; ')}`);
}

/**
 * When the stack answers again: the gateway reports `ok` and both API instances serve (round robin, so a few requests
 * are needed to meet both).
 */
export async function waitForStack(timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const seen = new Set<string>();
  for (;;) {
    try {
      const response = await fetch(`${env.gatewayUrl}/health`);
      const body = (await response.json()) as { status?: string };
      const instance = response.headers.get('x-instance-id');
      if (response.status === 200 && body.status === 'ok' && instance) seen.add(instance);
      else seen.clear();
      if (seen.size === 2) return;
    } catch {
      seen.clear();
    }
    if (Date.now() > deadline) throw new Error('the stack did not become healthy again');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** When a container was last started, as Docker records it: a restarted container has a new value. */
export async function startTimes(names: string[]): Promise<Record<string, string>> {
  const ids = (await run('docker', ['compose', 'ps', '-q', ...names])).stdout.trim().split('\n');
  const out = await run('docker', ['inspect', '-f', '{{.Name}} {{.State.StartedAt}}', ...ids]);
  const times: Record<string, string> = {};
  for (const line of out.stdout.trim().split('\n')) {
    const [container = '', startedAt = ''] = line.split(' ');
    const name = names.find((candidate) => container.endsWith(`-${candidate}-1`));
    if (name) times[name] = startedAt;
  }
  return times;
}

/** The exit code and stop time of a container that has stopped. */
export async function exitOf(name: string): Promise<{ code: number; finishedAt: number; startedAt: number }> {
  const id = (await run('docker', ['compose', 'ps', '-q', '-a', name])).stdout.trim();
  const out = await run('docker', ['inspect', '-f', '{{.State.ExitCode}} {{.State.FinishedAt}} {{.State.StartedAt}}', id]);
  const [code = '', finished = '', started = ''] = out.stdout.trim().split(' ');
  const ms = (stamp: string): number => Date.parse(stamp.replace(/(\.\d{3})\d*Z$/, '$1Z'));
  return { code: Number(code), finishedAt: ms(finished), startedAt: ms(started) };
}

/** Sends SIGKILL to the named services. Docker's restart policy may bring an API back by itself. */
export const killServices = async (names: string[]): Promise<void> => compose('kill', '-s', 'SIGKILL', ...names);

/** Stops several services in one call, as `docker compose stop a b` does, and returns how long that took. */
export async function stopServices(names: string[]): Promise<number> {
  const started = Date.now();
  await compose('stop', ...names);
  return Date.now() - started;
}

/**
 * How many consumers each worker has on each work queue, found through RabbitMQ's own bookkeeping: connections are
 * told apart by the IP address of the container they come from. A queue's total alone cannot tell 1 + 1 from 2 + 0.
 */
export async function consumersPerWorker(): Promise<Record<string, Record<string, number>>> {
  const ctl = async (...args: string[]): Promise<string[][]> =>
    (await run('docker', ['compose', 'exec', '-T', 'rabbitmq', 'rabbitmqctl', '-q', '--no-table-headers', ...args])).stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t'));
  const workerIps: Record<string, string> = {};
  for (const name of env.workers) {
    const id = (await run('docker', ['compose', 'ps', '-q', name])).stdout.trim();
    const ip = (await run('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', id])).stdout.trim();
    for (const address of ip.split(' ').filter(Boolean)) workerIps[address] = name;
  }
  const workerOfConnection = new Map(
    (await ctl('list_connections', 'pid', 'peer_host')).map(([pid = '', host = '']) => [pid, workerIps[host]]),
  );
  const connectionOfChannel = new Map((await ctl('list_channels', 'pid', 'connection')).map(([c = '', n = '']) => [c, n]));
  const counts: Record<string, Record<string, number>> = Object.fromEntries(env.workers.map((name) => [name, {}]));
  for (const [queue = '', channel = ''] of await ctl('list_consumers', 'queue_name', 'channel_pid')) {
    const worker = workerOfConnection.get(connectionOfChannel.get(channel) ?? '');
    if (worker) counts[worker]![queue] = (counts[worker]![queue] ?? 0) + 1;
  }
  return counts;
}
