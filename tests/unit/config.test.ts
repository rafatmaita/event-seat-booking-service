import { describe, expect, it } from 'vitest';
import { loadApiConfig, loadWorkerConfig } from '../../packages/config/src/index.js';

describe('loadApiConfig / loadWorkerConfig', () => {
  it('works with no variables at all', () => {
    expect(loadApiConfig({})).toEqual({
      port: 4000,
      instanceId: 'api-1',
      databaseUrl: 'postgres://booking:booking@postgres:5432/booking',
      redisUrl: 'redis://redis:6379',
      databasePoolSize: 10,
      logLevel: 'info',
    });
    expect(loadWorkerConfig({})).toMatchObject({ instanceId: 'worker-1', databasePoolSize: 8 });
  });
  it('has no prefetch setting: SPEC section 5 fixes it at 3 and the pool is sized for it', () => {
    expect(loadWorkerConfig({ WORKER_PREFETCH: '1' })).not.toHaveProperty('prefetch');
  });
  it('names the bad variable and does not print its value', () => {
    expect(() => loadApiConfig({ DB_POOL_MAX: 'ten' })).toThrow('DB_POOL_MAX');
    expect(() => loadApiConfig({ PORT: '70000' })).toThrow('PORT');
    expect(() => loadApiConfig({ LOG_LEVEL: 'loud' })).toThrow('LOG_LEVEL');
    expect(() => loadWorkerConfig({ AMQP_URL: 'http://rabbitmq' })).toThrow('AMQP_URL');
    expect(() => loadApiConfig({ REDIS_URL: 'not a url, secret-value' })).not.toThrow(/secret-value/);
    expect(() => loadApiConfig({ REDIS_URL: 'not a url, secret-value' })).toThrow('REDIS_URL');
  });
});
