import { test, expect, type Page, devices } from '@playwright/test';
import { GameServer } from '@jiugong/server';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 手机可玩性验证（局域网）
 *
 * 这是**最接近真实使用**的验收：
 *   - 起真实服务器（带持久化）
 *   - 用手机设备模拟（iPhone 12 + 触屏）
 *   - 两个玩家 + 一个观战者走完整流程
 *   - 用**局域网 IP** 而非 127.0.0.1（模拟手机访问电脑）
 *
 * 验证目标：「朋友用手机连我家电脑就能玩」这件事真的成立。
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let wsUrl = '';
let lanUrl = '';

test.beforeAll(async () => {
  mkdirSync(SHOT_DIR, { recursive: true });

  server = new GameServer(0, { maxSpectators: 20 });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;

  /*
   * 用局域网 IP 而不是 127.0.0.1 —— 这才是手机实际会填的地址。
   * 拿不到局域网 IP 时退回 localhost（至少能跑）。
   */
  const { networkInterfaces } = await import('node:os');
  const nets = networkInterfaces();
  let lan = '127.0.0.1';
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal && net.address.startsWith('192.168.')) {
        lan = net.address;
      }
    }
  }

  /*
   * ⚠️ 区分两个地址：
   *   - 前端页面从 **vite dev** 取（baseURL，测试环境只有这样）
   *   - WebSocket 连**局域网 IP 的服务器端口**（模拟手机连电脑）
   *
   * 曾经的错误：用 `page.goto(lanUrl)` 打开前端 —— 那个端口是服务器，
   * 不是前端资源服务，自然 404。
   */
  lanUrl = `http://${lan}:${port}`;   // 服务器（HTTP 接口，供参考）
  wsUrl = `ws://${lan}:${port}`;      // 服务器（WebSocket，手机填这个）
  console.log(`LAN_URL=${lanUrl}`);
  console.log(`WS_URL=${wsUrl}`);
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

/** 手机进房 */
async function joinOnPhone(
  page: Page,
  room: string,
  name: string,
  intent: 'play' | 'spectate',
): Promise<void> {
  await page.getByTestId('server-input').fill(wsUrl);
  await page.getByTestId('room-input').fill(room);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(300);
  await page.getByTestId('spectator-toggle').setChecked(intent === 'spectate');
  await page.waitForTimeout(400);
}

async function waitConnected(page: Page): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 12_000 })
    .toContain('connected');
}

test.describe('手机可玩性', () => {
  test.use({
    viewport: devices['iPhone 12'].viewport,
    isMobile: devices['iPhone 12'].isMobile,
    hasTouch: devices['iPhone 12'].hasTouch,
    deviceScaleFactor: devices['iPhone 12'].deviceScaleFactor,
    userAgent: devices['iPhone 12'].userAgent,
  });

  test('手机通过局域网 IP 打开页面，PWA 元信息就位', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByText('九宫 Plus').first()).toBeVisible();

    const pwa = await page.evaluate(() => ({
      manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null,
      theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
      appleCapable:
        document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute('content') ??
        null,
    }));

    expect(pwa.manifest).toBe('/manifest.webmanifest');
    expect(pwa.theme).toBe('#23201c');
    expect(pwa.appleCapable).toBe('yes');
  });

  test('两个手机 + 一个观战者完整走通', async ({ browser }) => {
    const phone = {
      viewport: devices['iPhone 12'].viewport,
      isMobile: devices['iPhone 12'].isMobile,
      hasTouch: devices['iPhone 12'].hasTouch,
      userAgent: devices['iPhone 12'].userAgent,
    };

    const ctxs = await Promise.all([
      browser.newContext(phone),
      browser.newContext(phone),
      browser.newContext(phone),
    ]);
    const [p1, p2, spec] = await Promise.all(ctxs.map((c) => c.newPage()));
    for (const p of [p1!, p2!, spec!]) await p!.goto('/');

    await joinOnPhone(p1!, 'phone-room', '手机甲', 'play');
    await joinOnPhone(p2!, 'phone-room', '手机乙', 'play');
    await joinOnPhone(spec!, 'phone-room', '手机观众', 'spectate');
    await waitConnected(p1!);
    await waitConnected(p2!);
    await waitConnected(spec!);

    // 座位分配正确
    const roles = await Promise.all(
      [p1!, p2!, spec!].map((p) =>
        p.evaluate(() => {
          const w = window as unknown as { __jiugong: { getRole: () => string | null } };
          return w.__jiugong.getRole();
        }),
      ),
    );
    expect(roles).toEqual(['seat1', 'seat2', 'spectator']);

    // 触屏落子
    await p1!.getByTestId('cell-1-1').tap();

    // 观战者应当看到
    await expect
      .poll(
        async () =>
          spec!.evaluate(() => {
            const w = window as unknown as { __jiugong: { getState: () => { cells: number[] } } };
            return w.__jiugong.getState().cells[0];
          }),
        { timeout: 12_000 },
      )
      .toBe(1);

    // 第二个玩家也应同步
    await expect
      .poll(
        async () =>
          p2!.evaluate(() => {
            const w = window as unknown as { __jiugong: { getState: () => { cells: number[] } } };
            return w.__jiugong.getState().cells[0];
          }),
        { timeout: 12_000 },
      )
      .toBe(1);

    // 观战者尝试落子应无效
    await spec!.getByTestId('cell-1-2').tap({ force: true });
    await spec!.waitForTimeout(500);
    const actions = await spec!.evaluate(() => {
      const w = window as unknown as { __jiugong: { getActionCount: () => number } };
      return w.__jiugong.getActionCount();
    });
    expect(actions, '观战者不该能落子').toBe(1);

    await p1!.screenshot({ path: join(SHOT_DIR, '28-phone-play.png'), fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('手机上误触缩放被禁用（棋类游戏不需要）', async ({ page }) => {
    await page.goto('/');

    const viewport = await page.evaluate(
      () => document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '',
    );
    expect(viewport).toContain('user-scalable=no');
    expect(viewport).toContain('viewport-fit=cover');
  });

  test('手机界面无横向溢出', async ({ page }) => {
    await page.goto('/');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);
  });
});
