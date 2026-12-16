// No imports and no DOM types: unit tests load this file directly.

/** Answers kept to estimate the offset. */
const WINDOW = 10;
/**
 * A new bound this far under the best one is not noise (whole-second headers and latency stay within about a second):
 * the device clock was stepped forward, so the old bounds are wrong. An answer that was only slow looks the same,
 * and then the clock is behind the server by about that delay until a quicker answer comes (one per second): the
 * countdown runs long, not short, for that time.
 */
const STEP_MS = 1500;

/**
 * The server's time, not the device's. A `Date` header has whole seconds, so one answer only says that the
 * server is between 0 and 1 s ahead of what it shows. Every answer gives a lower bound for the offset and the
 * largest of the recent ones is the closest; half a second is added for what is left. A countdown that
 * runs a little short is safe, one that runs long makes a person lose seats with time still on the screen.
 */
export function createServerClock() {
  const bounds: number[] = [];
  let offsetMs = 0;
  return {
    observe(dateHeader: string | null, receivedAtMs: number): void {
      const serverMs = dateHeader === null ? NaN : Date.parse(dateHeader);
      if (Number.isNaN(serverMs)) return;
      const bound = serverMs - receivedAtMs;
      if (bounds.length > 0 && Math.max(...bounds) - bound > STEP_MS) bounds.length = 0;
      bounds.push(bound);
      if (bounds.length > WINDOW) bounds.shift();
      offsetMs = Math.max(...bounds) + 500;
    },
    nowMs(): number {
      return Date.now() + offsetMs;
    },
  };
}

export type ServerClock = ReturnType<typeof createServerClock>;
