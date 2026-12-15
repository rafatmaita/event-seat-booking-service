import { describe, expect, it } from 'vitest';
import { parseWorkEnvelope } from '../../packages/contracts/src/work-envelope.js';
import type { WorkEnvelope } from '../../packages/contracts/src/work-envelope.js';

const expire: WorkEnvelope = {
  messageId: '5f1c2a0e-7a4b-4c55-9d2e-3a3d4f8b9c10',
  type: 'hold.expire',
  schemaVersion: 1,
  correlationId: 'req-1',
  eventId: 'summer-concert-2027',
  payload: { holdId: '0b8d6c3e-5c0a-4a63-8e55-1d0a7a2f6e11' },
  createdAt: '2027-06-20T17:00:00.123456Z',
};
const allocate: WorkEnvelope = { ...expire, type: 'waitlist.allocate', correlationId: null, payload: { section: 'B' } };

const text = (value: unknown) => JSON.stringify(value);

describe('parseWorkEnvelope', () => {
  it.each([
    ['hold.expire', expire],
    ['waitlist.allocate', allocate],
  ])('round-trips a valid %s envelope', (_name, envelope) => {
    expect(parseWorkEnvelope(text(envelope))).toEqual(envelope);
  });

  it.each([
    ['invalid JSON', '{not json'],
    ['a JSON value that is not an object', text([1])],
    ['type x', text({ ...expire, type: 'x' })],
    ['schemaVersion 2', text({ ...expire, schemaVersion: 2 })],
    ['hold.expire without holdId', text({ ...expire, payload: {} })],
    ['hold.expire with a section payload', text({ ...expire, payload: { section: 'A' } })],
    ['waitlist.allocate with section F', text({ ...allocate, payload: { section: 'F' } })],
    ['a missing messageId', text({ ...expire, messageId: undefined })],
    ['a correlationId that is a number', text({ ...expire, correlationId: 7 })],
  ])('returns null for %s', (_name, content) => {
    expect(parseWorkEnvelope(content)).toBeNull();
  });
});
