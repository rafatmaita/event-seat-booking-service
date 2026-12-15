import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDatabase, seedSummerConcert } from '@booking/database';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../support/env.js';
import { rows } from '../support/db.js';

const migrationSql = readFileSync(
  new URL('../../packages/database/prisma/migrations/0001_initial/migration.sql', import.meta.url),
  'utf8',
);
const database = createDatabase({ url: env.databaseUrl, poolSize: 2, applicationName: 'seed-test' });
afterAll(() => database.$disconnect());

const readSeats = () =>
  rows(`SELECT * FROM seats WHERE event_id = 'summer-concert-2027' ORDER BY section, row_no, seat_no`);

describe('seed', () => {
  it('repeating the seed changes nothing', async () => {
    await seedSummerConcert(database);
    const before = await readSeats();
    const [event] = await rows(`SELECT * FROM events WHERE id = 'summer-concert-2027'`);
    await seedSummerConcert(database);
    await seedSummerConcert(database);
    expect(before).toHaveLength(500);
    expect(await readSeats()).toEqual(before);
    expect(await rows(`SELECT * FROM events WHERE id = 'summer-concert-2027'`)).toEqual([event]);
  });

  it('refuses a database that is not UTF-8', async () => {
    const name = `ascii_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Client({ connectionString: env.databaseUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'SQL_ASCII' LC_COLLATE 'C' LC_CTYPE 'C'`);
      const url = new URL(env.databaseUrl);
      url.pathname = `/${name}`;
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      try {
        await expect(client.query(migrationSql)).rejects.toThrow('database encoding must be UTF8');
      } finally {
        await client.end();
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});
