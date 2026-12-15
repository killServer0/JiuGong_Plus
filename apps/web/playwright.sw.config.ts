import { defineConfig, devices } from '@playwright/test';

/**
 * Service Worker 专用配置。
 *
 * 与主配置的区别：跑的是 **vite preview（生产构建）**，
 * 因为 SW 在 dev 模式故意不注册。
 */
export default defineConfig({
  testDir: './tests/sw',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results-sw',
  use: {
    baseURL: 'http://127.0.0.1:5199',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npx vite preview --port 5199 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:5199',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
