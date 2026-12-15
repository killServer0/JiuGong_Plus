import { defineConfig, devices } from '@playwright/test';

/**
 * Cocos 构建产物验收配置。
 *
 * 跑的是 `build/web-mobile` 的静态产物，用 http-server 托管。
 * 必须用 HTTP 而非 file://（Cocos 用 SystemJS 动态 import，file:// 会被 CORS 拦）。
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results',
  timeout: 90_000,
  use: {
    baseURL: 'http://127.0.0.1:5300',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npx --yes http-server build/web-mobile -p 5300 -a 127.0.0.1 --silent',
    url: 'http://127.0.0.1:5300',
    reuseExistingServer: false,
    timeout: 60_000,
    cwd: '.',
  },
});
