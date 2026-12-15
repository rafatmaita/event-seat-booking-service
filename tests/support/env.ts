// Where the tests find the services started by `docker compose up`.
export const env = {
  gatewayUrl: process.env.GATEWAY_URL ?? 'http://localhost:8080',
  databaseUrl: process.env.TEST_DATABASE_URL ?? 'postgres://booking:booking@127.0.0.1:55432/booking',
  redisUrl: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379',
  amqpUrl: process.env.TEST_AMQP_URL ?? 'amqp://booking:booking@127.0.0.1:55672',
  workers: ['worker-1', 'worker-2'],
};
