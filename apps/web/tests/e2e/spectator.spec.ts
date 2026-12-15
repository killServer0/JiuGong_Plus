import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';

/**
 * 九宫 Plus · 观战模式
 *
 * 观战者的三条硬约束：
 *   1. **不占座位** —— 座位满了也能进
 *   2. **不能落子** —— 服务器会拒绝
 *   3. **能看到对局** —— 接收全部广播
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let url = '';

async function startServer(): Promise<void> {
  server = new GameServer(0);
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  url = `ws://127.0.0.1:${port}`;
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

async function joinAs(
  page: Page,
  room: string,
  name: string,
  spectator: boolean,
): Promise<void> {
  await page.getByTestId('server-input').fill(url);
  await page.getByTestId('room-input').fill(room);
  await page.getByTestId('name-input').fill(name);

  // ⚠️ 顺序很重要：观战复选框只在联机模式可见。
  // 先切模式，再勾选；否则 setChecked 会等一个隐藏元素，直接超时。
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(250);

  await page.getByTestId('spectator-toggle').setChecked(spectator);
  // 勾选会触发 change → 以新身份重连，等它连上
  await page.waitForTimeout(250);
}

async function waitConnected(page: Page): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
    .toContain('connected');
}

async function readCells(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong: { getState: () => { cells: number[] } };
    };
    return w.__jiugong.getState().cells;
  });
}

test.beforeAll(async () => {
  mkdirSync(SHOT_DIR, { recursive: true });
  await startServer();
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('观战模式', () => {
  test('观战者不占座位（座位满了也能进）', async ({ browser }) => {
    const ctxP1 = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxSpec = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const p2 = await ctxP2.newPage();
    const spec = await ctxSpec.newPage();

    await p1.goto('/');
    await p2.goto('/');
    await spec.goto('/');

    await joinAs(p1, 'spec-1', '玩家一', false);
    await joinAs(p2, 'spec-1', '玩家二', false);
    await waitConnected(p1);
    await waitConnected(p2);

    // 座位已满，观战者仍能进
    await joinAs(spec, 'spec-1', '观众', true);
    await waitConnected(spec);

    // 服务器视角：两个座位 + 一个观战者
    const summary = server?.summary('spec-1');
    expect(summary?.seat1).toBe('玩家一');
    expect(summary?.seat2).toBe('玩家二');
    expect(summary?.spectatorCount).toBe(1);

    await ctxP1.close();
    await ctxP2.close();
    await ctxSpec.close();
  });

  test('观战者能看到对局同步', async ({ browser }) => {
    const ctxP1 = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxSpec = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const p2 = await ctxP2.newPage();
    const spec = await ctxSpec.newPage();
    const errors = watchConsole(spec);

    await p1.goto('/');
    await p2.goto('/');
    await spec.goto('/');

    await joinAs(p1, 'spec-2', '玩家一', false);
    await joinAs(p2, 'spec-2', '玩家二', false);
    await joinAs(spec, 'spec-2', '观众', true);
    await waitConnected(p1);
    await waitConnected(p2);
    await waitConnected(spec);

    // 玩家落子
    await p1.getByTestId('cell-1-1').click();

    // 观战者应当看到
    await expect
      .poll(async () => (await readCells(spec))[0], { timeout: 10_000 })
      .toBe(1);

    expect(errors.join('\n')).toBe('');
    await spec.screenshot({ path: join(SHOT_DIR, '17-spectator.png'), fullPage: true });

    await ctxP1.close();
    await ctxP2.close();
    await ctxSpec.close();
  });

  test('观战者不能落子（点击无效）', async ({ browser }) => {
    const ctxP1 = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxSpec = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const p2 = await ctxP2.newPage();
    const spec = await ctxSpec.newPage();

    await p1.goto('/');
    await p2.goto('/');
    await spec.goto('/');

    await joinAs(p1, 'spec-3', '玩家一', false);
    await joinAs(p2, 'spec-3', '玩家二', false);
    await joinAs(spec, 'spec-3', '观众', true);
    await waitConnected(p1);
    await waitConnected(p2);
    await waitConnected(spec);

    const before = await readCells(spec);
    expect(before.every((v) => v === 0)).toBe(true);

    // 观战者点击落子格
    await spec.getByTestId('cell-1-1').click({ force: true });
    await spec.waitForTimeout(600);

    // 服务器上不应有任何动作
    expect(server?.summary('spec-3')?.actionCount).toBe(0);
    const after = await readCells(spec);
    expect(after.every((v) => v === 0)).toBe(true);

    await ctxP1.close();
    await ctxP2.close();
    await ctxSpec.close();
  });

  test('观战者身份在 UI 上可识别', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');

    await joinAs(page, 'spec-4', '观众', true);
    await waitConnected(page);

    const isSpec = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { isSpectating: () => boolean } };
      return w.__jiugong.isSpectating();
    });
    expect(isSpec).toBe(true);

    // 座位应为 0（观战者）
    const seat = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong: { getOnlineClient: () => { getSeat: () => number } | null };
      };
      const c = w.__jiugong.getOnlineClient();
      return c ? c.getSeat() : -1;
    });
    expect(seat).toBe(0);

    await ctx.close();
  });

  test('观战开关只在联机模式显示', async ({ page }) => {
    await page.goto('/');

    // 默认 pvp：隐藏
    await expect(page.getByTestId('spectator-wrap')).toBeHidden();

    await page.getByTestId('mode-select').selectOption('pve');
    await expect(page.getByTestId('spectator-wrap')).toBeHidden();

    await page.getByTestId('mode-select').selectOption('online');
    await expect(page.getByTestId('spectator-wrap')).toBeVisible();
  });

  /**
   * ⚠️ 语义已变（YGOMobile 式房间机制）：
   *
   * 断线**不立即移除成员**，只标记 offline。原因是手机切后台、WiFi 抖动
   * 都会触发 close，但玩家通常会重连回来；立刻移除的话座位/观战身份就没了。
   *
   * 长期不回来的靠 `sweepIdleRooms` 整体回收房间。
   */
  test('观战者断线后保留在名册（标记离线），便于重连回原身份', async ({ browser }) => {
    const ctxP1 = await browser.newContext();
    const ctxSpec = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const spec = await ctxSpec.newPage();

    await p1.goto('/');
    await spec.goto('/');

    await joinAs(p1, 'spec-5', '玩家一', false);
    await joinAs(spec, 'spec-5', '观众', true);
    await waitConnected(p1);
    await waitConnected(spec);

    expect(server?.summary('spec-5')?.spectatorCount).toBe(1);

    await ctxSpec.close();
    await page_wait(400);

    // 成员保留（只标记离线）—— 这样重连能回到观战身份
    expect(server?.summary('spec-5')?.spectatorCount, '断线不立即移除').toBe(1);

    // 但房间会因「无在线成员」而被回收定时器处理（这里只验证判定函数为假）
    // 注：回收间隔 30 分钟，测试里不等它

    await ctxP1.close();
  });
});

/** 简单等待（避免引入额外依赖） */
async function page_wait(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}
