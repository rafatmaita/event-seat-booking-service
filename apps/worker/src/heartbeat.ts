import { writeFileSync } from 'node:fs';

export const HEARTBEAT_FILE = '/tmp/worker-heartbeat';
export const STALE_AFTER_MS = 30_000;

/**
 * The health check looks at this file's age. The working loops touch it on every round, so a worker whose loops
 * are stuck or whose event loop is blocked goes stale; there is no timer of its own that could keep it fresh.
 */
export function startHeartbeat(file: string): { beat: () => void } {
  const beat = () => writeFileSync(file, '');
  beat();
  return { beat };
}
