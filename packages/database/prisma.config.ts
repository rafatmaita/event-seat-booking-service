import { defineConfig } from 'prisma/config';

// The local default matches compose.yaml and is not a secret. Inside Compose, DATABASE_URL is always set.
const url = process.env['DATABASE_URL'] ?? 'postgres://booking:booking@127.0.0.1:15432/booking';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url },
});
