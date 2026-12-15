// This file imports nothing from the workspace, so unit tests can load it without a build.

export interface SeatPosition {
  seatId: string;
  row: number;
  number: number;
}
export interface WaitingEntry {
  entryId: string;
  count: number;
}
export interface SeatOffer {
  entryId: string;
  seatIds: string[];
}

/**
 * R7, SPEC 4.3 "Allocate": walk the entries in order. An entry that does not fit is skipped. A fitting entry gets
 * the first run of adjacent seats in one row (lowest row, then lowest seat), else the lowest-numbered seats.
 * A seat is never given twice.
 */
export function allocateSeats(available: readonly SeatPosition[], waiting: readonly WaitingEntry[]): SeatOffer[] {
  let pool = [...available].sort((a, b) => a.row - b.row || a.number - b.number);
  const offers: SeatOffer[] = [];
  for (const entry of waiting) {
    if (entry.count < 1 || entry.count > pool.length) continue;
    const chosen = firstAdjacentRun(pool, entry.count) ?? pool.slice(0, entry.count);
    const taken = new Set(chosen.map((seat) => seat.seatId));
    pool = pool.filter((seat) => !taken.has(seat.seatId));
    offers.push({ entryId: entry.entryId, seatIds: chosen.map((seat) => seat.seatId) });
  }
  return offers;
}

/** `pool` is sorted by row, then number. */
function firstAdjacentRun(pool: readonly SeatPosition[], count: number): SeatPosition[] | null {
  let start = 0;
  for (let i = 1; i <= pool.length; i++) {
    const previous = pool[i - 1];
    const current = pool[i];
    const continues = current && previous && current.row === previous.row && current.number === previous.number + 1;
    if (continues) continue;
    if (i - start >= count) return pool.slice(start, start + count);
    start = i;
  }
  return null;
}
