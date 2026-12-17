import { expect, test, type Page } from '@playwright/test';
import { passLobby, joinByForm } from './lobby-helpers.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';

/**
 * 九宫 Plus · 联机浏览器验收
 *
 * 起一个**真的**联机服务器（@jiugong/server），开两个浏览器上下文当两个玩家，
 * 验证：
 *   1. 两人能连上同一房间
 *   2. A 落子后 B 的棋盘同步更新（走真实 WebSocket + 真实内核）
 *   3. 客户端复算与服务器一致（不出现 diverged）
 *   4. 控制台零错误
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
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
  return errors;
}

/** 把页面切到联机模式并填好参数 */
async function goOnline(page: Page, serverUrl: string, room: string, name: string): Promise<void> {
  // ⚠️ 顺序很重要：先填参数再切模式。
  // 若先切模式，会用**默认参数**连一次（默认房间 + 默认玩家名），
  // 之后再填参数又连一次 → 同一个房间被两个 playerId 占用 → 房间已满。
  await joinByForm(page, serverUrl, room, name);
}
test.beforeAll(async () => {
  mkdirSync(SHOT_DIR, { recursive: true });
  await startServer();
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('联机对战', () => {
  test('两个客户端能连上同一房间', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const errorsA = watchConsole(pageA);
    const errorsB = watchConsole(pageB);

    await pageA.goto('/');
    await pageB.goto('/');

    await goOnline(pageA, url, 'room1', '玩家A');
    await goOnline(pageB, url, 'room1', '玩家B');

    await expect
      .poll(async () => (await pageA.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');
    await expect
      .poll(async () => (await pageB.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');

    await pageA.screenshot({ path: join(SHOT_DIR, '10-online-connected.png'), fullPage: true });

    expect(errorsA.join('\n'), `A 控制台报错`).toBe('');
    expect(errorsB.join('\n'), `B 控制台报错`).toBe('');

    await ctxA.close();
    await ctxB.close();
  });

  test('A 落子后 B 的棋盘同步更新，且两端状态一致', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const errorsA = watchConsole(pageA);
    const errorsB = watchConsole(pageB);

    await pageA.goto('/');
    await pageB.goto('/');

    await goOnline(pageA, url, 'room-sync', '玩家A');
    await goOnline(pageB, url, 'room-sync', '玩家B');

    await expect
      .poll(async () => (await pageA.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');
    await expect
      .poll(async () => (await pageB.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');

    /*
     * 穿过房间大厅（waiting → rps → playing）。
     *
     * 本测试只关心「落子能不能同步」，不关心房间流程本身；
     * 但棋盘在 waiting/rps 阶段是隐藏的，不穿过大厅就点不到格子。
     */
    await passLobby(pageA, pageB);

    // A 落子：宫 1 格 1
    await pageA.getByTestId('cell-1-1').click();

    // B 的棋盘应当出现这枚子
    await expect
      .poll(
        async () => {
          const st = await pageB.evaluate(() => {
            const s = (
              window as unknown as {
                __jiugong: { getState: () => { cells: number[]; moveCount: number } };
              }
            ).__jiugong.getState();
            return { cell0: s.cells[0], moves: s.moveCount };
          });
          return st;
        },
        { timeout: 10_000 },
      )
      .toMatchObject({ cell0: 1, moves: 1 });

    // A 端也应同步（服务器广播）
    await expect
      .poll(
        async () =>
          pageA.evaluate(() => {
            const s = (
              window as unknown as {
                __jiugong: { getState: () => { cells: number[]; moveCount: number } };
              }
            ).__jiugong.getState();
            return s.cells[0];
          }),
        { timeout: 10_000 },
      )
      .toBe(1);

    // 两端都不能出现「状态分歧」
    const statusA = (await pageA.getByTestId('online-status').textContent()) ?? '';
    const statusB = (await pageB.getByTestId('online-status').textContent()) ?? '';
    expect(statusA, 'A 端不应出现状态分歧').not.toContain('diverged');
    expect(statusB, 'B 端不应出现状态分歧').not.toContain('diverged');

    await pageB.screenshot({ path: join(SHOT_DIR, '11-online-synced.png'), fullPage: true });

    expect(errorsA.join('\n'), `A 控制台报错`).toBe('');
    expect(errorsB.join('\n'), `B 控制台报错`).toBe('');

    await ctxA.close();
    await ctxB.close();
  });

  test('联机状态条能显示连接状态', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');

    await goOnline(page, url, 'room-status', '测试');

    /*
     * ⚠️ 断言「有内容」而不是「可见」。
     *
     * 房间流程是 waiting 阶段时，大厅会盖在棋盘区上方，
     * 而状态条在棋盘容器里 —— Playwright 判定为 hidden。
     * 但它的文本仍然可读，这正是本测试要验的东西（连接状态有没有显示出来）。
     */
    await expect
      .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');

    await ctx.close();
  });

  test('连不上服务器时显示错误状态而不是静默失败', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');

    // 指向一个没人在监听的端口
    await goOnline(page, 'ws://127.0.0.1:1', 'room-fail', '测试');

    await expect
      .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toMatch(/error|disconnected/i);

    await ctx.close();
  });

  test('重复设置相同选项不会重建连接（避免点击丢失）', async ({ browser }) => {
    /*
     * 需要两个玩家：单人房里「开始游戏」永远不可用（要两位棋手都准备），
     * 而棋盘在进入 playing 前是隐藏的 —— 单人测不到落子。
     */
    const ctx = await browser.newContext();
    const ctxB = await browser.newContext();
    const page = await ctx.newPage();
    const pageB = await ctxB.newPage();
    const errors = watchConsole(page);

    await page.goto('/');
    await pageB.goto('/');
    await goOnline(page, url, 'room-idem', '幂等测试');
    await goOnline(pageB, url, 'room-idem', '陪练');

    await expect
      .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');
    await expect
      .poll(async () => (await pageB.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('connected');

    /*
     * 触发「值没变」的 change —— 不应重建连接。
     *
     * `name-input` 已从页面移除（昵称搬进加入表单），
     * 改为对**底部控件的 mode 下拉**触发 change：它仍是 setOptions 的输入源之一，
     * 且值不变时 setOptions 会走「无变化」短路，正好验证幂等。
     */
    await page.evaluate(() => {
      const el = document.querySelector<HTMLSelectElement>('#mode');
      if (el) {
        el.value = 'online';
        el.dispatchEvent(new Event('change'));
        el.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(400);

    // 穿过大厅后仍能正常落子 —— 说明连接没被重建
    await passLobby(page, pageB);
    await page.getByTestId('cell-1-1').click();
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __jiugong: { getState: () => { cells: number[] } };
            };
            return w.__jiugong.getState().cells[0];
          }),
        { timeout: 10_000 },
      )
      .toBe(1);

    expect(errors.join('\n')).toBe('');
    await ctx.close();
    await ctxB.close();
  });
});
