import { defineConfig, devices } from '@playwright/test';

/**
 * 单文件 exe 验收。
 *
 * 不启动任何服务 —— 打的是已在跑的 `九宫Plus.exe`（默认 :5300）。
 */
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: ['exe.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results-exe',
  timeout: 150_000,
  use: {
    baseURL: 'http://127.0.0.1:5300',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
