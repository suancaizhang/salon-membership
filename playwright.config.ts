import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e', workers: 1, fullyParallel: false,
  globalTeardown: './scripts/e2e-teardown.ts',
  use: { baseURL: 'http://127.0.0.1:5183', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: `"${process.execPath.replaceAll('\\', '/')}" --import tsx scripts/e2e-server.ts`, url: 'http://127.0.0.1:5183', reuseExistingServer: false, timeout: 120000 },
});
