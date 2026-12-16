import { describe, expect, it } from 'vitest';
import { errorFields, describeUnexpectedError } from '../../apps/api/src/http/safe-error-log.js';
import { RateLimiterUnavailable } from '../../apps/api/src/rate-limit/rate-limiter-unavailable.js';
import { describePoolError } from '../../packages/database/src/pool-error.js';

describe('describeUnexpectedError: what an unexpected error may write to the log', () => {
  it('keeps user names and keys from a multi-line message out of the text', () => {
    const error = new Error('insert failed\nKey (user_id, key)=(alice, k-123) already exists.\nsecond detail: alice');
    const text = describeUnexpectedError(error, 'req-1');
    expect(text).not.toContain('alice');
    expect(text).not.toContain('k-123');
    expect(text).not.toContain('insert failed');
    expect(text).not.toContain('already exists');
  });
  it('keeps the class name, a string code, the request id and the frames', () => {
    const error = Object.assign(new TypeError('secret-value'), { code: '23505' });
    const lines = describeUnexpectedError(error, 'req-1').split('\n');
    expect(lines[0]).toBe('TypeError code=23505 requestId=req-1');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(1).every((line) => /^\s+at /.test(line))).toBe(true);
  });
  it('drops a code that is not a short plain token, and a class name that holds odd text', () => {
    const error = Object.assign(new Error('x'), { code: 'Key (user_id)=(alice)' });
    error.name = 'bad name (alice)';
    expect(describeUnexpectedError(error).split('\n')[0]).toBe('Error');
  });
  it('does not fail for things that are not errors', () => {
    expect(describeUnexpectedError('alice')).toBe('non-error thrown');
  });
});

describe('describePoolError: what the database pool may write to the log', () => {
  it('names the class and the code and leaves the message out', () => {
    const error = Object.assign(new Error('password authentication failed for user "alice" at db.internal'), {
      code: '28P01',
    });
    const text = describePoolError(error);
    expect(text).toContain('Error');
    expect(text).toContain('28P01');
    expect(text).not.toContain('alice');
    expect(text).not.toContain('db.internal');
  });
  it('copes with a value that is not an error', () => {
    expect(describePoolError('alice')).not.toContain('alice');
  });
});

describe('errorFields: the detail of an error', () => {
  it('is never copied from a raw database error, whose detail names users and keys', () => {
    const error = Object.assign(new Error('duplicate key'), {
      code: '23505',
      detail: 'Key (user_id, key)=(alice, k-123) already exists.',
    });
    const fields = errorFields(error);
    expect(fields).not.toHaveProperty('detail');
    expect(JSON.stringify(fields)).not.toContain('alice');
  });

  it('is copied from the limiter own error, which describeRedisFailure made safe', () => {
    const error = new RateLimiterUnavailable('ReplyError redis=WRONGTYPE', { cause: new Error('x') });
    expect(errorFields(error)).toMatchObject({ type: 'RateLimiterUnavailable', detail: 'ReplyError redis=WRONGTYPE' });
  });
});
