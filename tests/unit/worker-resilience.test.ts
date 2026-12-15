import { startRelay } from '@booking/messaging';
import { startHeartbeat, startLoop } from '@booking/worker';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('a heartbeat that cannot be written is reported and the relay keeps publishing', async () => {
  const reported: unknown[] = [];
  let claims = 0;
  const relay = startRelay({
    outbox: {
      claimDue: () => {
        claims += 1;
        return Promise.resolve([]);
      },
      markPublished: () => Promise.resolve(true),
      recordFailure: () => Promise.resolve(),
    },
    publisher: { publish: () => Promise.resolve('confirmed') },
    brokerReady: () => true,
    beat: () => {
      throw new Error('read-only file system');
    },
    onError: (error) => reported.push(error),
    intervalMs: 5,
  });
  await wait(60);
  await relay.stop();
  expect(claims).toBeGreaterThan(1);
  expect(reported.length).toBeGreaterThan(1);
});

const logger = () => {
  const lines: { level: string; message: string }[] = [];
  const log = {
    warn: (_fields: object, message: string) => lines.push({ level: 'warn', message }),
    error: (_fields: object, message: string) => lines.push({ level: 'error', message }),
  };
  return { lines, log: log as unknown as Parameters<typeof startLoop>[3] };
};

async function failOnce(error: Error): Promise<{ level: string; message: string }[]> {
  const { lines, log } = logger();
  const loop = startLoop('test', 5, () => Promise.reject(error), log);
  await wait(30);
  await loop.stop();
  return lines;
}

it('a database that is away for a moment is a warning, and the loop goes on', async () => {
  const lines = await failOnce(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
  expect(lines.length).toBeGreaterThan(1);
  expect(new Set(lines.map((line) => line.level))).toEqual(new Set(['warn']));
});

it('any other failure of a round is an error, and the loop goes on', async () => {
  const lines = await failOnce(new Error('a bug'));
  expect(lines.length).toBeGreaterThan(1);
  expect(new Set(lines.map((line) => line.level))).toEqual(new Set(['error']));
});

it('a deadlock is an error, although it is temporary, and the loop goes on', async () => {
  const lines = await failOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
  expect(lines.length).toBeGreaterThan(1);
  expect(new Set(lines.map((line) => line.level))).toEqual(new Set(['error']));
});

it('a heartbeat file that cannot be written is logged once, and again only when that changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-'));
  const lines: string[] = [];
  const log = {
    info: (_fields: object, message: string) => lines.push(`info: ${message}`),
    error: (_fields: object, message: string) => lines.push(`error: ${message}`),
  };
  try {
    const { beat } = startHeartbeat(join(dir, 'missing-directory', 'beat'), log);
    for (let round = 0; round < 20; round++) expect(() => beat()).not.toThrow();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^error: /);

    mkdirSync(join(dir, 'missing-directory'));
    beat();
    beat();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^info: /);

    const working = startHeartbeat(join(dir, 'beat'), log);
    working.beat();
    expect(lines).toHaveLength(2); // a file that never failed says nothing
  } finally {
    rmSync(dir, { recursive: true });
  }
});
