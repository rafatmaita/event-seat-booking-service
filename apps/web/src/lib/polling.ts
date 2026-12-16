// No imports and no DOM types: unit tests load this file directly.

export interface Poller {
  start(): void;
  stop(): void;
  /** Runs the task now, or straight after the one that is running. */
  refresh(): void;
}

/**
 * Runs `task` about every `intervalMs`, never two at once. `stop` aborts the running task's signal and nothing
 * starts afterwards, even if that task ignores the abort and finishes later.
 */
export function createPoller(task: (signal: AbortSignal) => Promise<void>, intervalMs: number): Poller {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let active = false;
  let rerun = false;

  const schedule = (delayMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(run, delayMs);
  };

  function run(): void {
    clearTimeout(timer);
    if (!active) return;
    if (controller) {
      rerun = true;
      return;
    }
    const mine = new AbortController();
    controller = mine;
    const startedAt = Date.now();
    void task(mine.signal)
      .catch(() => {}) // a failing task must not end the polling; the task reports its own errors
      .finally(() => {
        if (controller !== mine) return; // stopped meanwhile
        controller = undefined;
        if (!active) return;
        if (rerun) {
          rerun = false;
          run();
        } else {
          schedule(Math.max(0, intervalMs - (Date.now() - startedAt)));
        }
      });
  }

  return {
    start() {
      if (active) return;
      active = true;
      run();
    },
    stop() {
      active = false;
      rerun = false;
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
    },
    refresh() {
      if (active) run();
    },
  };
}
