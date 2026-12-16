import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const run = (...args: string[]) =>
  spawnSync(process.execPath, ['tests/load/run.ts', ...args], { encoding: 'utf8', timeout: 20_000 });

// A usage error ends the script before it touches the gateway or the database, so these need no services.
describe('npm run load: arguments', () => {
  it.each([
    ['an unknown flag', ['--bogus']],
    ['a stray word', ['extra']],
    ['a seed that is not a number', ['--seed', 'abc']],
    ['a negative seed', ['--seed', '-1']],
    ['a seed above 32 bits', ['--seed', '4294967296']],
    ['a window of 0 seconds', ['--window', '0']],
    ['more than 60 seconds', ['--window', '61']],
    ['no users', ['--users', '0']],
  ])('%s is a usage error with exit code 2 and no stack trace', (_name, args) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).not.toMatch(/\n\s+at /);
    expect(result.stdout).toBe('');
  });
});
