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

describe('describeError for a broker that refuses or closes a connection', () => {
  it('keeps the numeric AMQP reply code and still leaves the message and URL out', () => {
    const error = Object.assign(
      new Error('Handshake terminated by server: 403 (ACCESS-REFUSED) amqp://user:secret@host'),
      {
        code: 403,
      },
    );
    expect(JSON.stringify(describeError(error))).toBe('{"errorClass":"Error","code":403}');
  });

  it('drops a code that is not a short token or an integer', () => {
    const error = Object.assign(new Error('x'), { code: 'amqp://user:secret@host' });
    expect(describeError(error)).toEqual({ errorClass: 'Error' });
    expect(describeError(Object.assign(new Error('x'), { code: 1.5 }))).toEqual({ errorClass: 'Error' });
  });
});
