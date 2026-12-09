import { defineConfig } from '@playwright/test';

// The browser binary comes from the environment (never from the repository):
// PAIRSKETCH_BROWSER=<path to a Chromium executable>. Unset = Playwright's own.
const executablePath = process.env.PAIRSKETCH_BROWSER || undefined;

export default defineConfig({
  testDir: './test/e2e',
  testMatch: '**/*.spec.ts',
  // One worker, no retry: the latency judges measure wall-clock-sensitive paths
  // (with a monotonic clock) and must not compete for the CPU.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    browserName: 'chromium',
    viewport: { width: 1280, height: 800 },
    launchOptions: { executablePath },
    trace: 'off',
  },
});
