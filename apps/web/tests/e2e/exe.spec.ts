import { test, expect, type Page } from '@playwright/test';

/**
 * 单文件 exe 端到端验收
 *
 * 服务由 `九宫Plus.exe` 提供（不是 dev 服务器），
 * 走的是「解内嵌资源 → 静态服务 → WebSocket」这条真实路径。
 *
 * 验证：
 *   1. 页面能加载、棋盘渲染、无 JS 错误
 *   2. 完整房间流程（进房 → 准备 → 开始 → 猜拳 → 选边 → 下棋）
 *   3. 观战者正常
 */

const BASE = process.env['EXE_URL'] ?? 'http://127.0.0.1:5300';
const WS = BASE.replace(/^http/, 'ws');

async function join(page: Page, room: string, name: string): Promise<void> {
  await page.getByTestId('server-input').fill(WS);
  await page.getByTestId('room-input').fill(room);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(400);
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 15_000 })
    .toContain('connected');
}

async function phase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getPhase?: () => string | null } };
    return w.__jiugong?.getPhase?.() ?? null;
  });
}

test.describe('单文件 exe', () => {
  test('页面加载无错误', async ({ page, request }) => {
    const health = await request.get(`${BASE}/health`);
    expect(health.status()).toBe(200);
    console.log('   HEALTH=' + (await health.text()).slice(0, 120));

    const errs: string[] = [];
    page.on('pageerror', (e) => errs.push(e.message));

    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await expect(page.getByText('九宫 Plus').first()).toBeVisible();

    const cells = await page.locator('.jg-cell').count();
    console.log('   棋盘格数: ' + cells);
    expect(cells).toBe(81);
    expect(errs, 'JS 错误: ' + errs.join(' | ')).toEqual([]);

    await page.screenshot({ path: 'screenshots/exe-1-load.png', fullPage: true });
  });

  test('完整房间流程', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(500);
    }

    const room = 'exe-' + Date.now().toString().slice(-5);

    await join(p1!, room, '甲');
    await join(p2!, room, '乙');
    await p1!.waitForTimeout(1200);

    // 大厅出现，棋盘隐藏
    await expect(p1!.getByTestId('lobby')).toBeVisible({ timeout: 10_000 });
    expect(await phase(p1!)).toBe('waiting');
    await p1!.screenshot({ path: 'screenshots/exe-2-lobby.png', fullPage: true });

    // 房主 = 先来的
    expect(await p1!.getByTestId('lobby-host-badge').count()).toBe(1);
    expect(await p2!.getByTestId('lobby-host-badge').count()).toBe(0);

    // 准备 → 开始
    await p1!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(600);
    await p2!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(1200);

    await expect(p1!.getByTestId('lobby-start')).toBeEnabled();
    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1200);

    expect(await phase(p1!)).toBe('rps');
    await p1!.screenshot({ path: 'screenshots/exe-3-rps.png', fullPage: true });

    // 猜拳：甲石头 乙剪刀 → 甲赢
    await p1!.getByTestId('rps-rock').click();
    await p1!.waitForTimeout(500);
    await p2!.getByTestId('rps-scissors').click();
    await p1!.waitForTimeout(1500);

    await expect(p1!.getByTestId('rps-first')).toBeVisible({ timeout: 10_000 });
    await p1!.screenshot({ path: 'screenshots/exe-4-winner.png', fullPage: true });

    // 选先手 → 下棋
    await p1!.getByTestId('rps-first').click();
    await p1!.waitForTimeout(1500);

    expect(await phase(p1!)).toBe('playing');
    await expect(p1!.getByTestId('lobby')).toBeHidden({ timeout: 10_000 });

    // 落子同步
    await p1!.getByTestId('cell-1-1').click();
    await p1!.waitForTimeout(1500);

    const moves = await Promise.all(
      [p1!, p2!].map((p) =>
        p.evaluate(() => {
          const w = window as unknown as { __jiugong?: { getState?: () => { moveCount: number } } };
          return w.__jiugong?.getState?.()?.moveCount ?? -1;
        }),
      ),
    );
    console.log('   MOVES=' + JSON.stringify(moves));
    expect(moves).toEqual([1, 1]);

    await p1!.screenshot({ path: 'screenshots/exe-5-playing.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('第三人观战', async ({ browser }) => {
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, p3] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!, p3!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(500);
    }

    const room = 'sp-' + Date.now().toString().slice(-5);
    await join(p1!, room, '甲');
    await join(p2!, room, '乙');
    await join(p3!, room, '观众');
    await p3!.waitForTimeout(1500);

    await expect(p3!.getByTestId('lobby-spectator-hint')).toBeVisible({ timeout: 10_000 });
    expect(await p3!.getByTestId('lobby-ready').count(), '观战者无准备按钮').toBe(0);

    await p3!.screenshot({ path: 'screenshots/exe-6-spectator.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });
});
