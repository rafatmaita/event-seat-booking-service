import { describe, expect, it } from 'vitest';
import { describeRedisFailure } from '../../apps/api/src/rate-limit/redis-failure.js';

/** A stand-in for the ioredis error: its message quotes the key, which holds the user id. */
class ReplyError extends Error {
  override name = 'ReplyError';
}

describe('describeRedisFailure: what a failed limiter command may write to the log', () => {
  it('names the class, the Redis error word and the request, without user id, key or message text', () => {
    const error = new ReplyError('WRONGTYPE Operation against rate:hold:alice with key k-123 holding the wrong kind');
    const text = describeRedisFailure(error, 'req-1');
    expect(text).toContain('ReplyError');
    expect(text).toContain('redis=WRONGTYPE');
    expect(text).toContain('requestId=req-1');
    for (const secret of ['alice', 'k-123', 'holding the wrong kind']) expect(text).not.toContain(secret);
  });

  it('writes only the class when the message has no Redis error word', () => {
    const text = describeRedisFailure(new Error('Command timed out for alice'), 'req-2');
    expect(text).toContain('Error');
    expect(text).not.toContain('redis=');
    expect(text).not.toContain('alice');
  });

  it('does not fail on a thrown value that is not an error', () => {
    expect(describeRedisFailure('boom')).toBe('non-error thrown');
  });
});
