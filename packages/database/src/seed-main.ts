import { createDatabase } from './client.js';
import { seedSummerConcert } from './seed.js';

// The seed step of the `migrate` job: runs after the migrations, then exits.
const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL is required');
const db = createDatabase({ url, poolSize: 1, applicationName: 'migrate' });
try {
  await seedSummerConcert(db);
  console.log('seed complete');
} finally {
  await db.$disconnect();
}
