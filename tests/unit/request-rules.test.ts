import { describe, expect, it } from 'vitest';
import { fingerprint } from '../../packages/booking-core/src/fingerprint.js';
import { parseUserId } from '../../packages/contracts/src/user-id.js';

describe('fingerprint(operation, targetId, body)', () => {
  const base = fingerprint('hold.create', 'event-1', { seatIds: ['A-1-1', 'A-1-2'] });
  it('ignores the order of seats and of object keys', () => {
    expect(fingerprint('hold.create', 'event-1', { seatIds: ['A-1-2', 'A-1-1'] })).toBe(base);
    expect(fingerprint('hold.create', 'e', { a: 1, b: 2 })).toBe(fingerprint('hold.create', 'e', { b: 2, a: 1 }));
  });
  it('changes with the seats, the target and the operation', () => {
    expect(fingerprint('hold.create', 'event-1', { seatIds: ['A-1-1'] })).not.toBe(base);
    expect(fingerprint('hold.create', 'event-2', { seatIds: ['A-1-1', 'A-1-2'] })).not.toBe(base);
    expect(fingerprint('hold.confirm', 'event-1', { seatIds: ['A-1-1', 'A-1-2'] })).not.toBe(base);
  });
  it('accepts a missing or malformed body, because 422 is decided before validation', () => {
    for (const body of [undefined, null, 'text', { seatIds: 'A-1-1' }, { seatIds: [1, null] }]) {
      expect(fingerprint('hold.create', 'event-1', body)).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('parseUserId(rawHeader): string | null', () => {
  const asNodeReceivesIt = (name: string) => Buffer.from(name, 'utf8').toString('latin1');
  it('decodes UTF-8 bytes and counts characters, not bytes', () => {
    expect(parseUserId('rafat')).toBe('rafat');
    expect(parseUserId(asNodeReceivesIt('رفعت'))).toBe('رفعت');
    expect(parseUserId(asNodeReceivesIt('ر'.repeat(50)))).toBe('ر'.repeat(50));
  });
  it('keeps names that are not valid UTF-8 as latin1, so different people stay different', () => {
    expect(parseUserId('Jos\xe9')).toBe('José');
    expect(parseUserId('Jos\xe8')).toBe('Josè');
  });
  it('rejects missing, blank and over-long values', () => {
    for (const raw of [undefined, '', '   ', 'x'.repeat(51), asNodeReceivesIt('ر'.repeat(51))]) {
      expect(parseUserId(raw)).toBeNull();
    }
  });
});
