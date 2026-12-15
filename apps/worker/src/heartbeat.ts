import { writeFileSync } from 'node:fs';

export const HEARTBEAT_FILE = '/tmp/worker-heartbeat';
export const STALE_AFTER_MS = 30_000;

/**
 * The health check looks at this file's age. Only the relay loop touches it, on every round, so a worker whose relay
 * is stuck or whose event loop is blocked goes stale; there is no timer of its own that could keep it fresh.
 */
export function startHeartbeat(file: string): { beat: () => void } {
  // The relay's first round beats at once, so there is no write here that could end the process at start.
  return { beat: () => writeFileSync(file, '') };
}
