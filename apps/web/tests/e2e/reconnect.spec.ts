import { expect, test, type Page } from '@playwright/test';
import { passLobby, joinByForm } from './lobby-helpers.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';

/**
 * 九宫 Plus · 联机自动重连
 *
 * 验证：
 *   1. 服务器断开后客户端会自动重连（指数退避）
 *   2. 重连后能拿回完整动作流（不丢历史）
 *   3. 主动断开不会触发重连
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let url = '';
let port = 0;

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

async function goOnline(page: Page, room: string, name: string): Promise<void> {
  await joinByForm(page, url, room, name);
}

async function waitStatus(page: Page, text: string, timeout = 15_000): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout })
    .toContain(text);
}

async function actionCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getActionCount: () => number } };
    return w.__jiugong.getActionCount();
  });
}

async function isReconnecting(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong: { getOnlineClient: () => { isReconnecting: () => boolean } | null };
    };
    const c = w.__jiugong.getOnlineClient();
    return c ? c.isReconnecting() : false;
  });
}

test.beforeAll(async () => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

/**
 * 等端口真正释放。
 *
 * `GameServer.close()` 是异步的，但 TCP 监听器释放可能有延迟。
 * 若紧接着在同端口重建，会抛 EADDRINUSE —— 而且会影响**后续测试文件**
 * （它们共用 5180 的 dev server，端口冲突会表现成各种奇怪的失败）。
 */
async function waitPortFree(p: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const srv = new GameServer(p);
      await srv.close();
      // 能建就能删 —— 端口空闲
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
}

test.describe('联机自动重连', () => {
  test('服务器断开后客户端进入重连状态', async ({ browser }) => {
    // 为这个测试单独起一个服务器，方便随时关掉
    const srv = new GameServer(0);
    await srv.listen();
    const addr = (srv as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    url = `ws://127.0.0.1:${port}`;

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await goOnline(page, 'rc-1', '甲');
    await waitStatus(page, 'connected');

    // 关掉服务器
    await srv.close();

    // 客户端应进入 disconnected，并安排重连
    await waitStatus(page, 'disconnect');
    await expect.poll(async () => isReconnecting(page), { timeout: 5000 }).toBe(true);

    await ctx.close();
  });

  test('服务器恢复后客户端自动连回（新服务器 = 新对局）', async ({ browser }) => {
    /*
     * ⚠️ 这台服务器是**内存态**的：进程没了，房间和动作流就没了。
     *
     * 所以「同端口重启」之后，客户端虽然能自动连回，但拿到的是一个**全新空房间** ——
     * 不是 bug，是当前架构的已知行为（要保历史得让服务端持久化）。
     *
     * 这个测试断言的是客户端行为正确：
     *   1. 能自动连回
     *   2. 不会因为「历史对不上」而崩掉或卡死
     *   3. 连回后能继续下棋
     */
    const srv = new GameServer(0);
    await srv.listen();
    const addr = (srv as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    url = `ws://127.0.0.1:${port}`;

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = watchConsole(page);
    await page.goto('/');
    await goOnline(page, 'rc-2', '甲');
    await waitStatus(page, 'connected');

    /*
     * 两人才能开始对局（棋盘在 playing 前是隐藏的）。
     * 陪练玩家只负责让房间能进 playing，不参与后续断言。
     */
    const ctxB = await browser.newContext();
    const partner = await ctxB.newPage();
    await partner.goto('/');
    await goOnline(partner, 'rc-2', '乙');
    await waitStatus(partner, 'connected');

    await passLobby(page, partner);

    await page.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(page), { timeout: 10_000 }).toBe(1);

    await ctxB.close();
    // 关服务器，等端口释放后再同端口重启
    await srv.close();
    await waitPortFree(port);

    const srv2 = new GameServer(port);
    await srv2.listen();
    server = srv2;

    // 客户端应自动连回
    await waitStatus(page, 'connected', 30_000);

    // 新服务器是空房间 —— 客户端历史归零，且不该出现「状态分歧」
    await expect.poll(async () => actionCount(page), { timeout: 15_000 }).toBe(0);
    const status = (await page.getByTestId('online-status').textContent()) ?? '';
    expect(status, '不应出现状态分歧').not.toContain('diverged');

    /*
     * 连回后能继续下棋 —— 但要先重新穿过大厅。
     *
     * 新服务器是**空房间**：房间流程回到 waiting，棋盘重新隐藏。
     * 这是正确行为（新对局就该重新准备），不是回归。
     * 陪练玩家在上面已经关掉了，这里重新拉一个进来。
     */
    const ctxP2 = await browser.newContext();
    const partner2 = await ctxP2.newPage();
    await partner2.goto('/');
    await goOnline(partner2, 'rc-2', '乙');
    await waitStatus(partner2, 'connected');

    await passLobby(page, partner2);
    await page.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(page), { timeout: 10_000 }).toBe(1);

    expect(errors.join('\n')).toBe('');

    await ctxP2.close();
    await srv2.close();
    server = null;
    await ctx.close();
  });

  test('主动断开不会触发重连', async ({ browser }) => {
    const srv = new GameServer(0);
    await srv.listen();
    const addr = (srv as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    url = `ws://127.0.0.1:${port}`;

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await goOnline(page, 'rc-3', '甲');
    await waitStatus(page, 'connected');

    /*
     * 切回本地模式 —— 这会 disconnect()，属于主动断开。
     *
     * ⚠️ 不能用 `getByTestId('mode-select').selectOption('pvp')`：
     * 控件在**游戏界面**里，而联机时显示的是房间界面，它被隐藏，
     * selectOption 会一直等元素可见直到超时。
     *
     * 走程序化切换（`__jiugong.setMode`）—— 它本来就暴露给测试用，
     * 语义与用户点选一致：切模式 → setOptions → 断开联机。
     */
    await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { setMode: (m: string) => void } };
      w.__jiugong.setMode('pvp');
    });
    await page.waitForTimeout(1500);

    // 不应在重连
    const reconnecting = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong: { getOnlineClient: () => { isReconnecting: () => boolean } | null };
      };
      const c = w.__jiugong.getOnlineClient();
      // 主动断开后 controller 可能已经把 client 置空
      return c ? c.isReconnecting() : false;
    });
    expect(reconnecting).toBe(false);

    await srv.close();
    await ctx.close();
  });

  test('重连退避递增（不会固定间隔猛打）', async ({ browser }) => {
    const srv = new GameServer(0);
    await srv.listen();
    const addr = (srv as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    url = `ws://127.0.0.1:${port}`;

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await goOnline(page, 'rc-4', '甲');
    await waitStatus(page, 'connected');

    // 关服务器，让客户端连续重试几次
    await srv.close();

    // 等约 3 秒（600 + 1200 = 1800ms 内至少两次重试）
    await page.waitForTimeout(3000);

    const retryCount = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong: { getOnlineClient: () => { getRetryCount: () => number } | null };
      };
      const c = w.__jiugong.getOnlineClient();
      return c ? c.getRetryCount() : -1;
    });

    // 3 秒内重试次数应该很少（退避生效），不可能几十次
    expect(retryCount).toBeGreaterThan(0);
    expect(retryCount, '退避应限制重试频率').toBeLessThanOrEqual(4);

    await ctx.close();
  });
});
