export const SECTIONS = ['A', 'B', 'C', 'D', 'E'] as const;
export type Section = (typeof SECTIONS)[number];

export const MAX_SEATS_PER_HOLD = 6;

// Rows and seat numbers run from 1 to 10 without a leading zero (docs/schema.sql).
const SEAT_ID = /^([A-E])-([1-9]|10)-([1-9]|10)$/;

export interface SeatPositionParts {
  section: Section;
  row: number;
  number: number;
}

export function parseSeatId(value: string): SeatPositionParts | null {
  const match = SEAT_ID.exec(value);
  if (!match) return null;
  return { section: match[1] as Section, row: Number(match[2]), number: Number(match[3]) };
}

/** Section, then row, then seat number, all numeric. Ids that are not seat ids sort last, by text. */
export function compareSeatIds(a: string, b: string): number {
  const left = parseSeatId(a);
  const right = parseSeatId(b);
  if (!left || !right) return left ? -1 : right ? 1 : a < b ? -1 : a > b ? 1 : 0;
  if (left.section !== right.section) return left.section < right.section ? -1 : 1;
  return left.row - right.row || left.number - right.number;
}
