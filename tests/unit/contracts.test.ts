import { describe, expect, it } from 'vitest';
import {
  compareSeatIds,
  isValidIdempotencyKey,
  parseHoldBody,
  parseUserId,
  parseWaitlistBody,
} from '../../packages/contracts/src/index.js';

describe('compareSeatIds', () => {
  it('sorts numerically', () => {
    expect(['B-1-1', 'A-10-1', 'A-2-10', 'A-2-9'].sort(compareSeatIds)).toEqual(['A-2-9', 'A-2-10', 'A-10-1', 'B-1-1']);
  });
});

describe('parseHoldBody', () => {
  it('sorts valid seats and refuses the rest', () => {
    expect(parseHoldBody({ seatIds: ['A-2-1', 'A-1-1'] })).toEqual(['A-1-1', 'A-2-1']);
    const seven = ['A-1-1', 'A-1-2', 'A-1-3', 'A-1-4', 'A-1-5', 'A-1-6', 'A-1-7'];
    const six = seven.slice(0, 6);
    expect(parseHoldBody({ seatIds: six })).toEqual(six);
    const refused: unknown[] = [
      null,
      undefined,
      'A-1-1',
      [],
      { seatIds: [] },
      { seatIds: seven },
      { seatIds: ['A-1-1', 'A-1-1'] },
      { seatIds: ['A-0-1'] },
      { seatIds: ['A-11-1'] },
      { seatIds: ['A-01-1'] },
      { seatIds: ['A-1-11'] },
      { seatIds: ['F-1-1'] },
      { seatIds: ['a-1-1'] },
      { seatIds: [1] },
      { seatIds: 'A-1-1' },
    ];
    for (const body of refused) expect(parseHoldBody(body)).toBeNull();
  });
  it('ignores unknown fields', () => {
    expect(parseHoldBody({ seatIds: ['B-3-4'], extra: true })).toEqual(['B-3-4']);
  });
});

describe('parseWaitlistBody', () => {
  it('accepts a section and a count from 1 to 6', () => {
    expect(parseWaitlistBody({ section: 'C', count: 6 })).toEqual({ section: 'C', count: 6 });
    for (const body of [
      null,
      {},
      { section: 'F', count: 1 },
      { section: 'A', count: 0 },
      { section: 'A', count: 7 },
      { section: 'A', count: 1.5 },
      { section: 'A', count: '2' },
    ]) {
      expect(parseWaitlistBody(body)).toBeNull();
    }
  });
});

describe('isValidIdempotencyKey', () => {
  it('accepts 1 to 255 printable ASCII characters', () => {
    expect(isValidIdempotencyKey('k')).toBe(true);
    expect(isValidIdempotencyKey('k'.repeat(255))).toBe(true);
    for (const value of ['', 'k'.repeat(256), 'a\tb', 'é']) expect(isValidIdempotencyKey(value)).toBe(false);
  });
});

describe('parseUserId', () => {
  const asNodeReceivesIt = (name: string) => Buffer.from(name, 'utf8').toString('latin1');
  it('counts an emoji as one character', () => {
    expect(parseUserId(asNodeReceivesIt('😀'.repeat(50)))).toBe('😀'.repeat(50));
    expect(parseUserId(asNodeReceivesIt('😀'.repeat(51)))).toBeNull();
  });
  it('keeps a leading byte order mark, so the name stays a different user', () => {
    expect(parseUserId(asNodeReceivesIt('\uFEFFJosé'))).toBe('\uFEFFJosé');
    expect(parseUserId(asNodeReceivesIt('\uFEFFJosé'))).not.toBe(parseUserId(asNodeReceivesIt('José')));
  });
});
