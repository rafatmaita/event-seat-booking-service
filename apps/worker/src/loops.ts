import { setTimeout as sleep } from 'node:timers/promises';
import {
  cleanUp,
  isDeadlockError,
  isTemporaryDatabaseError,
  repairMissingWork,
  resendStuckWork,
} from '@booking/database';
import type { Database } from '@booking/database';
import { describeError } from '@booking/messaging';
import type { Loop } from '@booking/messaging';
import type { Logger } from 'pino';

export const RECONCILER_INTERVAL_MS = 5_000;
export const CLEAN_UP_INTERVAL_MS = 60 * 60 * 1000;
const CLEAN_UP_BATCH_SIZE = 1_000;

/**
 * A database that is away for a moment is expected now and then, so it is a warning; anything else is a bug. So is a
 * deadlock, although it is temporary: the design says it cannot happen (SPEC section 4.1).
 */
function reportFailure(log: Logger, name: string, error: unknown, fields: object = {}): void {
  const report = isTemporaryDatabaseError(error) && !isDeadlockError(error) ? log.warn : log.error;
  report.call(log, { ...fields, ...describeError(error) }, `${name} failed, it will run again`);
}

/**
 * Runs `round` now and then every `intervalMs`. A round that fails is logged and the loop goes on: it never ends the
 * process. It never touches the heartbeat: only the relay loop does, so a stuck relay cannot be hidden by a loop that is fine.
 */
export function startLoop(name: string, intervalMs: number, round: () => Promise<void>, log: Logger): Loop {
  const stopping = new AbortController();
  const running = (async () => {
    while (!stopping.signal.aborted) {
      try {
        await round();
      } catch (error) {
        reportFailure(log, name, error);
      }
      await sleep(intervalMs, undefined, { signal: stopping.signal }).catch(() => {});
    }
  })();
  return {
    async stop() {
      stopping.abort();
      await running;
    },
  };
}

/** Re-sends stuck work, then repairs lost work, which should never be found. */
export function startReconciler(db: Database, log: Logger): Loop {
  return startLoop(
    'reconciler',
    RECONCILER_INTERVAL_MS,
    async () => {
      const resent = await resendStuckWork(db);
      if (resent > 0) log.warn({ resent }, 'stuck work sent again');
      await repairMissingWork(
        db,
        (what, eventId) => log.error({ eventId }, `repaired lost work: ${what}`),
        (error, eventId) => reportFailure(log, 'repair', error, { eventId }),
      );
    },
    log,
  );
}

export function startCleanUp(db: Database, log: Logger): Loop {
  return startLoop(
    'clean-up',
    CLEAN_UP_INTERVAL_MS,
    async () => {
      const removed = await cleanUp(db, CLEAN_UP_BATCH_SIZE);
      log.info(removed, 'clean-up finished');
    },
    log,
  );
}
