import { describe, expect, it } from 'vitest';
import { allocateSeats, type SeatPosition } from '../../packages/booking-core/src/allocation.js';

const seat = (row: number, number: number): SeatPosition => ({ seatId: `A-${row}-${number}`, row, number });
const ids = (result: ReturnType<typeof allocateSeats>) => result.map((offer) => [offer.entryId, ...offer.seatIds]);

describe('allocateSeats(available, waiting): R7 as a pure function', () => {
  it('gives the first fitting entry adjacent seats', () => {
    const available = [seat(1, 1), seat(1, 3), seat(2, 5), seat(2, 6)];
    expect(ids(allocateSeats(available, [{ entryId: 'w1', count: 2 }]))).toEqual([['w1', 'A-2-5', 'A-2-6']]);
  });
  it('does not treat the end of one row and the start of the next as adjacent', () => {
    const available = [seat(1, 10), seat(2, 1), seat(3, 4), seat(3, 5)];
    expect(ids(allocateSeats(available, [{ entryId: 'w1', count: 2 }]))).toEqual([['w1', 'A-3-4', 'A-3-5']]);
  });
  it('falls back to the lowest-numbered seats', () => {
    expect(ids(allocateSeats([seat(1, 5), seat(1, 1), seat(4, 4)], [{ entryId: 'w1', count: 2 }]))).toEqual([['w1', 'A-1-1', 'A-1-5']]);
  });
  it('sorts numerically, so row 10 comes after row 2', () => {
    expect(ids(allocateSeats([seat(10, 1), seat(2, 1)], [{ entryId: 'w1', count: 1 }]))).toEqual([['w1', 'A-2-1']]);
  });
  it('skips an entry that does not fit and never gives one seat to two entries', () => {
    const available = [seat(1, 1), seat(1, 2), seat(1, 3)];
    const waiting = [{ entryId: 'big', count: 4 }, { entryId: 'two', count: 2 }, { entryId: 'also-two', count: 2 }, { entryId: 'one', count: 1 }];
    expect(ids(allocateSeats(available, waiting))).toEqual([['two', 'A-1-1', 'A-1-2'], ['one', 'A-1-3']]);
  });
  it('handles nobody waiting and nothing available', () => {
    expect(allocateSeats([seat(1, 1)], [])).toEqual([]);
    expect(allocateSeats([], [{ entryId: 'w1', count: 1 }])).toEqual([]);
  });
});
