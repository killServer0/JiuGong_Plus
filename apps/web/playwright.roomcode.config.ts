import { defineConfig, devices } from '@playwright/test';

/** 房间号三入口验收 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: ['roomcode.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results-roomcode',
  timeout: 150_000,
  use: {
    baseURL: 'http://127.0.0.1:5180',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // 自动起 vite（本地房间不需要服务器，但页面本身要能加载）
  webServer: {
    command: 'npx vite --port 5180 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:5180',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
