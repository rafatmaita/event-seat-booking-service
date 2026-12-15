import { describe, expect, it } from 'vitest';
import { workLogFields } from '../../packages/messaging/src/logging.js';

describe('workLogFields', () => {
  it('carries the id of the message, its type and the request id of the call that caused it, and no payload', () => {
    const fields = workLogFields({ messageId: 'm-1', type: 'hold.expire', correlationId: 'req-9' });
    expect(fields).toEqual({ messageId: 'm-1', type: 'hold.expire', correlationId: 'req-9' });
  });

  it('is empty for a message that could not be read', () => {
    expect(workLogFields(null)).toEqual({});
  });
});
