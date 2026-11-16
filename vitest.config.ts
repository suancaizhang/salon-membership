import { defineConfig } from 'vitest/config';

export default defineConfig({ test: {
  include: ['tests/**/*.test.ts'],
  globalSetup: ['tests/global-setup.ts'],
  setupFiles: ['tests/legacy-trading-setup.ts'],
  testTimeout: 15000,
  hookTimeout: 60000,
  fileParallelism: false,
} });
