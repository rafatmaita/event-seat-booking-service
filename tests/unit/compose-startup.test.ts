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
