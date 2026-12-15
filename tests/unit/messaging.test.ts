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
  it('keeps the numeric reply code of a connection that was open and is closed by the broker', () => {
    const error = Object.assign(new Error('Connection closed: 320 (CONNECTION-FORCED) amqp://user:secret@host'), {
      code: 320,
    });
    expect(JSON.stringify(describeError(error))).toBe('{"errorClass":"Error","code":320}');
  });

  it('takes the reply code and name from a refused handshake, which amqplib reports without a code property', () => {
    const error = new Error(
      'Handshake terminated by server: 403 (ACCESS-REFUSED) with message "ACCESS_REFUSED - Login was refused using authentication mechanism PLAIN. For details see the broker logfile." user:secret@host',
    );
    expect(JSON.stringify(describeError(error))).toBe('{"errorClass":"Error","code":403,"reason":"ACCESS-REFUSED"}');
  });

  it('does not take anything from a message that only resembles a refused handshake', () => {
    expect(describeError(new Error('x Handshake terminated by server: 403 (ACCESS-REFUSED)'))).toEqual({
      errorClass: 'Error',
    });
    expect(describeError(new Error('Handshake terminated by server: 4031 (secret)'))).toEqual({ errorClass: 'Error' });
  });

  it('drops a code that is not a short token or an integer', () => {
    const error = Object.assign(new Error('x'), { code: 'amqp://user:secret@host' });
    expect(describeError(error)).toEqual({ errorClass: 'Error' });
    expect(describeError(Object.assign(new Error('x'), { code: 1.5 }))).toEqual({ errorClass: 'Error' });
  });
});
