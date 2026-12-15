import { readFileSync } from 'node:fs';
import { startLoop } from '@booking/worker';
import { expect, it } from 'vitest';

it('runs its rounds without any heartbeat, which only the relay may touch', async () => {
  let rounds = 0;
  const loop = startLoop(
    'test',
    5,
    () => {
      rounds += 1;
      return Promise.resolve();
    },
    { error: () => {} } as unknown as Parameters<typeof startLoop>[3],
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  await loop.stop();
  expect(rounds).toBeGreaterThan(1);
});

it('hands the heartbeat to the relay only, so a stuck relay turns the worker unhealthy', () => {
  const main = readFileSync(new URL('../../apps/worker/src/main.ts', import.meta.url), 'utf8');
  expect(main.match(/heartbeat\.beat/g)).toHaveLength(1);
  expect(main).toMatch(/startRelay\(\{[^]*?beat: heartbeat\.beat/);
});
