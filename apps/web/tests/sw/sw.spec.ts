import { test, expect } from '@playwright/test';

/**
 * 九宫 Plus · Service Worker 实际注册验证
 *
 * ⚠️ 这个测试**不跑在 vite dev 上**。
 *
 * 原因：`pwa.ts` 里 dev 模式故意不注册 SW（否则热更新会被旧缓存挡住）。
 * 要验证 SW 真能注册，必须用**生产构建 + 静态服务**。
 *
 * 运行方式：`pnpm --filter @jiugong/web test:sw`
 * （脚本会先 vite build，再由 playwright.sw.config.ts 起 vite preview）
 */

/*
 * baseURL 由 playwright.sw.config.ts 的 webServer 提供（vite preview）。
 * 不需要环境变量，配置本身就跑生产构建。
 */
test.describe('Service Worker（生产构建）', () => {

  test('SW 注册成功且处于 activated 状态', async ({ page }) => {
    await page.goto('/');

    const state = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return { supported: false };

      // 等注册完成（最多 10 秒）
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((r) => setTimeout(() => r(null), 10_000)),
      ]);

      if (!reg) return { supported: true, registered: false };

      return {
        supported: true,
        registered: true,
        scope: reg.scope,
        activeState: reg.active?.state ?? null,
        scriptURL: reg.active?.scriptURL ?? null,
      };
    });

    expect(state.supported, '浏览器应支持 SW').toBe(true);
    expect(state.registered, 'SW 应注册成功').toBe(true);
    expect(state.scope).toContain('/');
    expect(state.activeState).toBe('activated');
    expect(state.scriptURL).toContain('/sw.js');
  });

  test('SW 已缓存应用外壳', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    // 等预缓存完成
    await page.waitForTimeout(1500);

    const cached = await page.evaluate(async () => {
      const names = await caches.keys();
      const jiugong = names.filter((n) => n.startsWith('jiugong-static-'));
      if (jiugong.length === 0) return { caches: names, urls: [] };

      const cache = await caches.open(jiugong[0]!);
      const keys = await cache.keys();
      return { caches: jiugong, urls: keys.map((k) => new URL(k.url).pathname) };
    });

    expect(cached.caches.length, '应有 jiugong-static-* 缓存').toBeGreaterThan(0);
    expect(cached.urls).toContain('/');
    expect(cached.urls).toContain('/manifest.webmanifest');
    expect(cached.urls).toContain('/icon-192.png');
  });

  test('断网后仍能打开首页（离线可用）', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForTimeout(1500);

    // 先正常加载一次，确保缓存就绪
    await page.reload();
    await expect(page.getByText('九宫 Plus').first()).toBeVisible();

    // 断网
    await context.setOffline(true);

    try {
      await page.reload();

      // 离线状态下页面仍应渲染出来
      await expect(page.getByText('九宫 Plus').first()).toBeVisible({ timeout: 10_000 });

      // 棋盘也在（说明 JS 从缓存加载成功）
      const cellCount = await page.locator('.jg-cell').count();
      expect(cellCount, '离线时棋盘仍应渲染').toBeGreaterThan(0);
    } finally {
      await context.setOffline(false);
    }
  });

  test('动态接口不被缓存（/health 始终取最新）', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForTimeout(1000);

    const hit = await page.evaluate(async () => {
      const names = await caches.keys();
      for (const n of names) {
        const cache = await caches.open(n);
        const keys = await cache.keys();
        const bad = keys.filter((k) => /\/(health|archive|rooms)/.test(new URL(k.url).pathname));
        if (bad.length > 0) return bad.map((b) => new URL(b.url).pathname);
      }
      return [];
    });

    expect(hit, '/health 等动态接口不该进缓存').toEqual([]);
  });
});
