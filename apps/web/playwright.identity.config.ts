import { defineConfig, devices } from '@playwright/test';

/** 身份切换（上桌 ⇄ 观战）验收 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: ['identity.spec.ts', 'lock.spec.ts', 'aiwin.spec.ts', 'exit.spec.ts', 'rematch.spec.ts', 'settle.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results-identity',
  timeout: 150_000,
  use: {
    baseURL: 'http://127.0.0.1:5180',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npx vite --port 5180 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:5180',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
