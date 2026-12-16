import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// `npm run coverage` runs the rules from their sources: with the compiled package the report showed 34.5% of the
// branches (every use case at 0%), with the alias 57.1%, because the compiled copy was not mapped back to src.
// Normal runs use the compiled package, as the applications do.
const resolve = process.env.COVERAGE_FROM_SOURCE
  ? {
      alias: { '@booking/booking-core': fileURLToPath(new URL('packages/booking-core/src/index.ts', import.meta.url)) },
    }
  : {};

export default defineConfig({
  test: {
    // Used by `npm run coverage`: branch coverage of the rules package over the unit and core projects.
    coverage: {
      provider: 'v8',
      include: ['packages/booking-core/src/**/*.ts'],
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'coverage',
    },
    projects: [
      { resolve, test: { name: 'unit', include: ['tests/unit/**/*.test.ts', 'packages/**/*.test.ts'] } },
      {
        resolve,
        test: {
          name: 'core',
          include: ['tests/core/**/*.test.ts'],
          setupFiles: ['tests/support/setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
          fileParallelism: false,
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/support/global-setup.ts'],
          setupFiles: ['tests/support/setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000,
          // T3 kills the shared worker containers, so test files must not run side by side.
          fileParallelism: false,
        },
      },
    ],
  },
});
