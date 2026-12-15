import { describe, expect, it } from 'vitest';
import { withHeartbeat } from '../../packages/messaging/src/broker.js';
import { describeError } from '../../packages/messaging/src/safe-error.js';

describe('withHeartbeat', () => {
  it('adds the 15 s AMQP heartbeat and keeps the rest of the URL', () => {
    expect(withHeartbeat('amqp://user:pw@rabbitmq:5672')).toBe('amqp://user:pw@rabbitmq:5672?heartbeat=15');
  });

  it('keeps a heartbeat that the URL already names', () => {
    expect(withHeartbeat('amqp://user:pw@rabbitmq:5672?heartbeat=7')).toBe('amqp://user:pw@rabbitmq:5672?heartbeat=7');
  });
});

describe('describeError', () => {
  it('names the class and code and leaves the message out', () => {
    const error = Object.assign(new Error('connect to amqp://user:secret@host failed'), { code: 'ECONNREFUSED' });
    expect(JSON.stringify(describeError(error))).toBe('{"errorClass":"Error","code":"ECONNREFUSED"}');
  });
});
