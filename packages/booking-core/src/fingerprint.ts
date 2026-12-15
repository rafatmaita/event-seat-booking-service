import { createHash } from 'node:crypto';

// This file imports nothing from the workspace, so unit tests can load it without a build.

export type FingerprintOperation = 'hold.create' | 'hold.confirm';

/**
 * SHA-256 of operation, target id and canonical body (SPEC 7.1). Object keys are written in sorted order, and
 * `seatIds` is sorted when it is an array of strings, so the same seats in another order are the same request.
 * Any body is accepted: a 400 for a bad body is decided after the idempotency check.
 */
export function fingerprint(operation: FingerprintOperation, targetId: string, body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify([operation, targetId, canonical(body, '')]))
    .digest('hex');
}

function canonical(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonical(item, ''));
    return key === 'seatIds' && value.every((item) => typeof item === 'string') ? items.sort() : items;
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, item]) => [name, canonical(item, name)]),
    );
  }
  return value === undefined ? null : value;
}
