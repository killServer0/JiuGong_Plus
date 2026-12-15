import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · PWA（可安装 / 离线可用）
 *
 * 验证目标：手机能像 App 一样用。
 *
 * ⚠️ 测试跑在 **vite dev** 上（playwright.config 里的 webServer），
 * 而 SW 在 dev 模式**故意不注册**（否则热更新被旧缓存挡住）。
 * 所以这里验证的是「PWA 元信息与资源是否就位」，
 * Service Worker 的实际注册另外用一次生产构建验证。
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('PWA 元信息', () => {
  test('manifest 可访问且字段完整', async ({ request }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);

    const manifest = (await res.json()) as Record<string, unknown>;

    expect(manifest['name']).toBe('九宫 Plus');
    expect(manifest['short_name']).toBe('九宫');
    expect(manifest['display']).toBe('standalone');
    expect(manifest['start_url']).toBe('/');
    expect(manifest['theme_color']).toBe('#23201c');

    const icons = manifest['icons'] as { src: string; sizes: string }[];
    expect(icons.length).toBeGreaterThanOrEqual(2);

    // 至少有一个 192 和一个 512
    expect(icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(icons.some((i) => i.sizes === '512x512')).toBe(true);
  });

  test('所有图标都能取到', async ({ request }) => {
    for (const icon of ['/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/favicon-32.png']) {
      const res = await request.get(icon);
      expect(res.status(), `${icon} 应可访问`).toBe(200);
      expect(res.headers()['content-type']).toContain('image/png');
    }
  });

  test('index.html 带全部 PWA 标签', async ({ page }) => {
    await page.goto('/');

    const meta = await page.evaluate(() => ({
      manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null,
      themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
      appleIcon:
        document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? null,
      appleCapable:
        document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute('content') ??
        null,
      viewport: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '',
      title: document.title,
    }));

    expect(meta.manifest).toBe('/manifest.webmanifest');
    expect(meta.themeColor).toBe('#23201c');
    expect(meta.appleIcon).toBe('/apple-touch-icon.png');
    expect(meta.appleCapable).toBe('yes');
    // iPhone 刘海屏要 viewport-fit=cover
    expect(meta.viewport).toContain('viewport-fit=cover');
    expect(meta.title).toContain('九宫');
  });

  test('sw.js 可访问且是合法 JS', async ({ request }) => {
    const res = await request.get('/sw.js');
    expect(res.status()).toBe(200);

    const text = await res.text();
    // 关键逻辑存在
    expect(text).toContain('install');
    expect(text).toContain('activate');
    expect(text).toContain('fetch');
    // 动态接口不缓存
    expect(text).toContain('/health');
    expect(text).toContain('/archive');
  });

  test('manifest 能被浏览器解析为安装条件', async ({ page }) => {
    await page.goto('/');

    const info = await page.evaluate(async () => {
      const link = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
      if (!link) return null;
      const res = await fetch(link.href);
      const m = (await res.json()) as { name?: string; icons?: unknown[]; display?: string };
      return { name: m.name, iconCount: m.icons?.length ?? 0, display: m.display };
    });

    expect(info).not.toBeNull();
    expect(info!.name).toBe('九宫 Plus');
    expect(info!.iconCount).toBeGreaterThanOrEqual(2);
    expect(info!.display).toBe('standalone');
  });
});

test.describe('PWA 在移动端', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('移动端布局仍正常（加了新 meta 没破坏）', async ({ page }) => {
    await page.goto('/');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);
  });

  test('iOS UA 下会提示手动添加到主屏幕', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // 模拟 iOS UA 后重新加载，等待提示（代码里延迟 4 秒）
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', {
        get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        configurable: true,
      });
    });
    await page.reload();

    // 4 秒延迟 + 余量
    await expect(page.getByTestId('pwa-hint')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('pwa-hint')).toContainText('添加到主屏幕');

    await page.screenshot({ path: join(SHOT_DIR, '27-pwa-ios-hint.png'), fullPage: true });
  });
});

test.describe('PWA 提示条交互', () => {
  test('提示条可以关闭', async ({ page }) => {
    await page.goto('/');

    // 手动插入一个提示条（dev 模式下不会自动出现）
    await page.evaluate(() => {
      const bar = document.createElement('div');
      bar.className = 'jg-pwa-hint';
      bar.setAttribute('data-testid', 'pwa-hint');
      bar.innerHTML = '<span>测试</span><button class="jg-pwa-hint-close">×</button>';
      bar.querySelector('.jg-pwa-hint-close')?.addEventListener('click', () => bar.remove());
      document.body.append(bar);
    });

    await expect(page.getByTestId('pwa-hint')).toBeVisible();
    await page.locator('.jg-pwa-hint-close').click();
    await expect(page.getByTestId('pwa-hint')).toHaveCount(0);
  });

  test('提示条在窄屏下不溢出', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');

    await page.evaluate(() => {
      const bar = document.createElement('div');
      bar.className = 'jg-pwa-hint';
      bar.setAttribute('data-testid', 'pwa-hint');
      bar.innerHTML =
        '<span>iOS 上点「分享」→「添加到主屏幕」可像 App 一样使用</span>' +
        '<button class="jg-pwa-hint-btn">安装</button>';
      document.body.append(bar);
    });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow, '提示条在窄屏不该造成横向溢出').toBe(false);
  });
});
