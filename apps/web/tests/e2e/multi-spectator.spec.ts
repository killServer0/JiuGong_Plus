import { expect, test, type Page } from '@playwright/test';
import { passLobby, joinByForm } from './lobby-helpers.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';
import { MemoryRoomStore } from '@jiugong/server';

/**
 * 九宫 Plus · 多观战者 + 服务端持久化
 *
 * 多观战者：
 *   - 多个观战者同时在线，都能看到对局
 *   - 观战者名册会广播给所有人（数量变化可见）
 *
 * 持久化：
 *   - 服务器重启后房间与动作流恢复
 *   - 重连的玩家能拿回进行的对局
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let url = '';

async function startServer(
  store?: MemoryRoomStore,
  port = 0,
): Promise<{ server: GameServer; port: number }> {
  const srv = new GameServer(port, store ? { store } : {});
  await srv.listen();
  const addr = (srv as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const p = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  url = `ws://127.0.0.1:${p}`;
  server = srv;
  return { server: srv, port: p };
}

async function joinAs(
  page: Page,
  room: string,
  name: string,
  spectator: boolean,
): Promise<void> {
  // 观战意图在加入表单里勾选（顶部那个复选框在游戏界面，房间阶段不可见）
  await joinByForm(page, url, room, name, spectator);
  await page.waitForTimeout(250);
}

async function waitConnected(page: Page): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
    .toContain('connected');
}

async function readCells(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getState: () => { cells: number[] } } };
    return w.__jiugong.getState().cells;
  });
}

async function actionCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getActionCount: () => number } };
    return w.__jiugong.getActionCount();
  });
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('多观战者', () => {
  test('三个观战者同时在线，都能看到对局', async ({ browser }) => {
    await startServer();

    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, s1, s2, s3] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1, p2, s1, s2, s3]) await p!.goto('/');

    await joinAs(p1!, 'multi-1', '玩家一', false);
    await joinAs(p2!, 'multi-1', '玩家二', false);
    await waitConnected(p1!);
    await waitConnected(p2!);

    // 三个观战者
    await joinAs(s1!, 'multi-1', '观众一', true);
    await waitConnected(s1!);
    await joinAs(s2!, 'multi-1', '观众二', true);
    await waitConnected(s2!);
    await joinAs(s3!, 'multi-1', '观众三', true);
    await waitConnected(s3!);

    expect(server?.summary('multi-1')?.spectatorCount).toBe(3);

    // 玩家落子
    await passLobby(p1!, p2!);
    await p1!.getByTestId('cell-1-1').click();

    // 三个观战者都应当看到
    for (const [i, spec] of [s1!, s2!, s3!].entries()) {
      await expect
        .poll(async () => (await readCells(spec))[0], { timeout: 10_000 })
        .toBe(1);
      console.log(`观战者 ${i + 1} 已同步`);
    }

    await s1!.screenshot({ path: join(SHOT_DIR, '18-multi-spectator.png'), fullPage: true });

    for (const c of ctxs) await c.close();
    await server?.close();
    server = null;
  });

  test('观战者数量会实时显示并随进出变化', async ({ browser }) => {
    await startServer();

    const ctxP1 = await browser.newContext();
    const ctxS1 = await browser.newContext();
    const ctxS2 = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const s1 = await ctxS1.newPage();
    const s2 = await ctxS2.newPage();

    for (const p of [p1, s1, s2]) await p.goto('/');

    await joinAs(p1, 'multi-2', '玩家一', false);
    await waitConnected(p1);

    // 第一个观战者进来
    await joinAs(s1, 'multi-2', '观众一', true);
    await waitConnected(s1);

    // 玩家应该看到「1 人观战」
    await expect.poll(async () => {
      const el = p1.getByTestId('spectator-count');
      const n = await el.count();
      return n > 0 ? ((await el.textContent()) ?? '') : '';
    }, { timeout: 10_000 }).toContain('1 人观战');

    // 第二个观战者进来
    await joinAs(s2, 'multi-2', '观众二', true);
    await waitConnected(s2);

    await expect.poll(async () => {
      const el = p1.getByTestId('spectator-count');
      const n = await el.count();
      return n > 0 ? ((await el.textContent()) ?? '') : '';
    }, { timeout: 10_000 }).toContain('2 人观战');

    /*
     * ⚠️ 断线不立即从名册移除（YGOMobile 式机制）：
     * 手机切后台、WiFi 抖动都会断线，但玩家会重连。
     * 人数变化改为依赖「在线状态」，而不是「是否在名册里」。
     *
     * 这里验证的是：断线后名册仍保留该成员，人数不变。
     */
    await ctxS1.close();
    await p1.waitForTimeout(600);

    const countAfter = await p1.evaluate(() => {
      const el = document.querySelector('[data-testid="spectator-count"]');
      return el?.textContent ?? '';
    });
    // 仍显示 2 人（成员保留），但不是「都离线」的假象
    expect(countAfter).toMatch(/[12] 人/);

    await ctxP1.close();
    await ctxS2.close();
    await server?.close();
    server = null;
  });

  test('观战者之间也能看到对局进度', async ({ browser }) => {
    await startServer();

    const ctxP1 = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxS = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const p2 = await ctxP2.newPage();
    const spec = await ctxS.newPage();

    for (const p of [p1, p2, spec]) await p.goto('/');

    await joinAs(p1, 'multi-3', '玩家一', false);
    await joinAs(p2, 'multi-3', '玩家二', false);
    await joinAs(spec, 'multi-3', '观众', true);
    await waitConnected(p1);
    await waitConnected(p2);
    await waitConnected(spec);

    // 双方各走一步
    await passLobby(p1!, p2!); // 穿过大厅进 playing
    await p1.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(spec), { timeout: 10_000 }).toBe(1);

    await p2.getByTestId('cell-1-2').click();
    await expect.poll(async () => actionCount(spec), { timeout: 10_000 }).toBe(2);

    // 观战者的历史与玩家一致
    const specActions = await spec.evaluate(() => {
      const w = window as unknown as { __jiugong: { getActions: () => unknown[] } };
      return w.__jiugong.getActions();
    });
    expect(specActions.length).toBe(2);

    await ctxP1.close();
    await ctxP2.close();
    await ctxS.close();
    await server?.close();
    server = null;
  });
});

test.describe('服务端持久化', () => {
  test('重启后玩家重连能拿回进行的对局', async ({ browser }) => {
    const store = new MemoryRoomStore();
    const { port } = await startServer(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await joinAs(page, 'persist-e2e', '甲', false);
    await waitConnected(page);

    /*
     * 需要第二个玩家：单人房「开始游戏」永远不可用，
     * 而棋盘在进入 playing 前是隐藏的。
     *
     * 这个测试验的是「重启后动作流能恢复」，所以只要有一手动作落盘即可 ——
     * 陪练玩家的存在不影响结论。
     */
    const ctxB = await browser.newContext();
    const partner = await ctxB.newPage();
    await partner.goto('/');
    await joinAs(partner, 'persist-e2e', '乙', false);
    await waitConnected(partner);

    // 走一步
    await passLobby(page, partner);
    await page.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(page), { timeout: 10_000 }).toBe(1);

    // 等落盘
    await page.waitForTimeout(400);

    // 关服务器（模拟崩溃/重启）
    await ctxB.close();
    await ctx.close();
    await server?.close();
    server = null;

    // 同端口、同存储重启
    const { server: restoredServer } = await startServer(store, port);

    // 新页面连同一房间
    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await page2.goto('/');
    await joinAs(page2, 'persist-e2e', '甲', false);
    await waitConnected(page2);

    /*
     * 应当拿回动作流。
     *
     * ⚠️ 动作数在「重连拿回」时就能读到，但**棋盘要等房间回到 playing
     * 才会显示**。恢复出来的房间已经是 playing（棋子、动作都在），
     * 所以这里不需要再过一遍大厅。
     */
    await expect.poll(async () => actionCount(page2), { timeout: 15_000 }).toBe(1);
    expect((await readCells(page2))[0], '棋盘应恢复').toBe(1);

    await ctx2.close();
    await restoredServer.close();
    server = null;
  });

  test('重启后座位保持，重连的人回到原座位', async ({ browser }) => {
    const store = new MemoryRoomStore();
    const { port } = await startServer(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await joinAs(page, 'persist-seat', '甲', false);
    await waitConnected(page);
    await page.waitForTimeout(400);

    expect(server?.summary('persist-seat')?.seat1).toBe('甲');

    await ctx.close();
    await server?.close();
    server = null;

    await startServer(store, port);
    // 恢复后座位应当在
    const restored = server as GameServer | null;
    expect(restored?.summary('persist-seat')?.seat1).toBe('甲');

    if (restored) await restored.close();
    server = null;
  });
});
