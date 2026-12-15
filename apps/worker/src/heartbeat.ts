import { writeFileSync } from 'node:fs';

export const HEARTBEAT_FILE = '/tmp/worker-heartbeat';
export const BEAT_EVERY_MS = 10_000;
export const STALE_AFTER_MS = 30_000;

/** The health check looks at this file's age; a worker with a blocked event loop stops touching it. */
export function startHeartbeat(file: string): { beat(): void } {
  const beat = () => writeFileSync(file, '');
  beat();
  return { beat };
}
