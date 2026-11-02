import { defineConfig } from '@playwright/test';

// End-to-end tests drive the real built app (npm run build first). AI and speech-to-text are replaced by
// deterministic fakes (KESTREL_E2E=1); audio comes from a WAV fixture fed through Chromium's fake microphone.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
