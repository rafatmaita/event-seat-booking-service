import { defineConfig, devices } from '@playwright/test';

// Needs the stack from `docker compose up -d --build --wait`: the page at :3000 proxies /api to the gateway.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  outputDir: '../../test-results',
  // Each test makes its own event and users, but the 2-second timing checks need a quiet machine.
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  expect: { timeout: 5_000 },
  use: {
    baseURL: process.env.WEB_URL ?? 'http://localhost:3000',
    // Fixed, so the event time in the page is the same on every machine.
    timezoneId: 'Asia/Dubai',
    locale: 'en-GB',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
