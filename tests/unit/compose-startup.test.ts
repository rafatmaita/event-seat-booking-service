import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const compose = readFileSync(new URL('../../compose.yaml', import.meta.url), 'utf8');

describe('compose start order', () => {
  it('probes PostgreSQL over TCP so the temporary init server (Unix socket only) never reads as healthy', () => {
    const line = compose.split('\n').find((l) => l.includes('pg_isready'));
    expect(line).toBeDefined();
    expect(line).toMatch(/pg_isready -h 127\.0\.0\.1 /);
  });

  it('retries the migration a bounded number of times', () => {
    expect(compose).toMatch(/until \.\/node_modules\/\.bin\/prisma migrate deploy; do/);
    expect(compose).toMatch(/\[ "\$\$n" -ge 10 \] && exit 1/);
  });
});

describe('compose connection URLs', () => {
  it('lets DATABASE_URL and AMQP_URL from the environment replace the built-in URLs, like REDIS_URL', () => {
    expect(compose).toMatch(/DATABASE_URL: \$\{DATABASE_URL:-postgres:\/\//);
    expect(compose).toMatch(/AMQP_URL: \$\{AMQP_URL:-amqp:\/\//);
  });

  it('offers them in .env.example only as comments, so copying the file keeps the parts working on their own', () => {
    const example = readFileSync(new URL('../../.env.example', import.meta.url), 'utf8');
    expect(example).not.toMatch(/^DATABASE_URL=/m);
    expect(example).not.toMatch(/^AMQP_URL=/m);
    expect(example).toMatch(/^# DATABASE_URL=/m);
    expect(example).toMatch(/^# AMQP_URL=/m);
  });
});

describe('compose image names', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  it.each(['APP_IMAGE', 'WEB_IMAGE'])(
    '%s can be overridden and is documented where the other variables are',
    (name) => {
      expect(compose).toContain(`\${${name}:-`);
      expect(read('../../.env.example')).toMatch(new RegExp(`^# ${name}=`, 'm'));
      expect(read('../../docs/INFRASTRUCTURE.md')).toContain(`\`${name}\``);
    },
  );
});
