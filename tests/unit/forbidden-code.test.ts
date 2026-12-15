import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const forbidden = [/(?<!\.)\bnow\(\)/i, /current_timestamp/i, /\.nack\(/];

function sourceDirectories(): string[] {
  const directories = ['apps', 'packages'].flatMap((group) =>
    readdirSync(join(root, group)).map((name) => join(root, group, name, 'src')),
  );
  return [...directories, join(root, 'packages', 'database', 'prisma')];
}

function filesIn(directory: string): string[] {
  try {
    statSync(directory);
  } catch {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return filesIn(path);
    return /\.(ts|sql)$/.test(entry.name) ? [path] : [];
  });
}

describe('code that must never appear (SPEC 4.1 and 5)', () => {
  it('the patterns do catch what they are meant to catch', () => {
    expect(forbidden[0]?.test('SELECT now()')).toBe(true);
    expect(forbidden[0]?.test('clock.now()')).toBe(false);
    expect(forbidden[1]?.test('DEFAULT CURRENT_TIMESTAMP')).toBe(true);
    expect(forbidden[2]?.test('channel.nack(message)')).toBe(true);
  });
  const files = sourceDirectories().flatMap(filesIn);
  it('finds the source files it is supposed to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });
  it.each(forbidden.map((pattern) => [String(pattern), pattern] as const))('no file matches %s', (_name, pattern) => {
    const offenders = files.filter((file) => pattern.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
