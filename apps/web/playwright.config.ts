import { defineConfig, devices } from '@playwright/test';

/**
 * 浏览器端测试配置。
 *
 * 关键约束：
 *   - `reuseExistingServer: false` —— 每次跑都用全新实例，避免脏状态
 *   - 失败时保留 trace 与截图，作为验收证据
 *
 * 用 `vite dev` 而不是 `vite preview`：
 *   有效性测试（effectiveness.spec.ts）要临时改源码注入 bug，
 *   preview 跑的是构建产物，改源码不生效；dev server 直接读源码。
 */
export default defineConfig({
  testDir: './tests/e2e',
  /*
   * exe.spec.ts 打的是**独立运行的 `九宫Plus.exe`**（:5300），
   * 不是本配置里的 vite dev（:5180）。
   *
   * 放进这里跑必然失败（连不上 :5300），且它验证的是打包产物而非源码。
   * 单独用 `playwright.exe.config.ts` 跑 —— 先启动 exe 再执行：
   *
   *   node scripts/build-exe.mjs
   *   dist-exe/九宫Plus.exe
   *   npx playwright test --config playwright.exe.config.ts
   */
  testIgnore: ['exe.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    baseURL: 'http://127.0.0.1:5180',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 900, height: 1100 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npx vite --port 5180 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:5180',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
