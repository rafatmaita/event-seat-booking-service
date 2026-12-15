import { writeFileSync } from 'node:fs';
import { describeError } from '@booking/messaging';

export const HEARTBEAT_FILE = '/tmp/worker-heartbeat';
export const STALE_AFTER_MS = 30_000;

interface HeartbeatLog {
  info(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

/**
 * The health check looks at this file's age. Only the relay loop touches it, on every round, so a worker whose relay
 * is stuck or whose event loop is blocked goes stale; there is no timer of its own that could keep it fresh.
 * A file that cannot be written is logged when that starts and when it ends, not on all four rounds a second.
 */
export function startHeartbeat(file: string, log: HeartbeatLog): { beat: () => void } {
  let failing = false;
  // The relay's first round beats at once, so there is no write here that could end the process at start.
  return {
    beat: () => {
      try {
        writeFileSync(file, '');
      } catch (error) {
        if (!failing)
          log.error(describeError(error), 'heartbeat file cannot be written, the worker will turn unhealthy');
        failing = true;
        return;
      }
      if (failing) log.info({}, 'heartbeat file can be written again');
      failing = false;
    },
  };
}
