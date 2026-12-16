import { expect, test, type Page } from '@playwright/test';
import { passLobby, joinByForm } from './lobby-helpers.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';

/**
 * 九宫 Plus · 房间机制（浏览器验收）
 *
 * 用户提的需求，逐条用真浏览器验证：
 *   1. 相同房号进同一房间
 *   2. 入房可选上桌 / 观战
 *   3. 上桌满了自动转观战
 *   4. 有空位时观战者能切回上桌
 *   5. 对局已开始也能中途加入观战
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let url = '';

async function startServer(maxSpectators = 20): Promise<void> {
  server = new GameServer(0, { maxSpectators });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  url = `ws://127.0.0.1:${port}`;
}

/** 进房：可指定意图 */
async function joinRoomAs(
  page: Page,
  room: string,
  name: string,
  intent: 'play' | 'spectate',
): Promise<void> {
  /*
   * 观战意图在**加入表单里**勾选。
   *
   * 不能再走「先连上、再勾顶部 spectator-toggle 重连」——
   * 房间界面的表单提交才是唯一的进房入口，
   * 顶部工具栏那个复选框现在只在游戏界面里，且不会触发重连。
   */
  await joinByForm(page, url, room, name, intent === 'spectate');
  await page.waitForTimeout(300);
}

async function waitConnected(page: Page): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
    .toContain('connected');
}

async function role(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getRole: () => string | null } };
    return w.__jiugong.getRole();
  });
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('房间机制', () => {
  test('前两个想上桌的人各坐一个座位', async ({ browser }) => {
    await startServer();
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));
    await p1!.goto('/');
    await p2!.goto('/');

    await joinRoomAs(p1!, 'rm-1', '甲', 'play');
    await joinRoomAs(p2!, 'rm-1', '乙', 'play');
    await waitConnected(p1!);
    await waitConnected(p2!);

    expect(await role(p1!)).toBe('seat1');
    expect(await role(p2!)).toBe('seat2');

    // 座位条显示两人
    await expect(p1!.getByTestId('seat-bar')).toContainText('甲');
    await expect(p1!.getByTestId('seat-bar')).toContainText('乙');

    for (const c of ctxs) await c.close();
  });

  test('**第三个人想上桌 → 自动转观战，并收到提示**', async ({ browser }) => {
    await startServer();
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, p3] = await Promise.all(ctxs.map((c) => c.newPage()));
    for (const p of [p1, p2, p3]) await p!.goto('/');

    await joinRoomAs(p1!, 'rm-2', '甲', 'play');
    await joinRoomAs(p2!, 'rm-2', '乙', 'play');
    await joinRoomAs(p3!, 'rm-2', '丙', 'play'); // 想上桌但满了
    await waitConnected(p1!);
    await waitConnected(p2!);
    await waitConnected(p3!);

    expect(await role(p3!), '第三个人应被降级为观战').toBe('spectator');

    // 应有明确提示（不能让人以为自己坐下了）
    await expect(p3!.getByTestId('notice')).toContainText('座位已满');

    // 观战徽章出现
    // 房间界面里「你在观战」徽章（游戏界面那个同名徽章此时不可见）
    await expect(p3!.locator('[data-testid="lobby"] [data-testid="spectator-badge"]')).toBeVisible();

    // 服务器视角（summary 返回的是**显示名**，不是 playerId）
    expect(server?.summary('rm-2')?.seat1).toBe('甲');
    expect(server?.summary('rm-2')?.seat2).toBe('乙');
    expect(server?.summary('rm-2')?.spectatorCount).toBe(1);

    await p3!.screenshot({ path: join(SHOT_DIR, '25-room-downgraded.png'), fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('主动勾选「只想观战」不会被安排座位', async ({ browser }) => {
    await startServer();
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, spec] = await Promise.all(ctxs.map((c) => c.newPage()));
    await p1!.goto('/');
    await spec!.goto('/');

    await joinRoomAs(p1!, 'rm-3', '甲', 'play');
    await joinRoomAs(spec!, 'rm-3', '观众', 'spectate');
    await waitConnected(p1!);
    await waitConnected(spec!);

    expect(await role(spec!), '空位也不坐').toBe('spectator');
    expect(server?.summary('rm-3')?.seat2).toBeNull();

    for (const c of ctxs) await c.close();
  });

  test('**有空位时观战者能点上桌**', async ({ browser }) => {
    await startServer();
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, spec] = await Promise.all(ctxs.map((c) => c.newPage()));
    for (const p of [p1, p2, spec]) await p!.goto('/');

    await joinRoomAs(p1!, 'rm-4', '甲', 'play');
    await joinRoomAs(p2!, 'rm-4', '乙', 'play');
    await joinRoomAs(spec!, 'rm-4', '观众', 'spectate');
    await waitConnected(p1!);
    await waitConnected(p2!);
    await waitConnected(spec!);

    /*
     * 座位操作的入口是**身份切换器**（identity-sit / identity-spectate）。
     *
     * 之前是 lobby-sit / lobby-stand 两个独立按钮，现在合并成两段式开关 ——
     * 「上桌 ⇄ 观战」是同一个身份的两个状态，分开摆看不出这层关系。
     */
    // 三个都连上了，座位满 → 观战者的「上桌」应禁用
    await expect(spec!.getByTestId('identity-sit')).toBeVisible();
    await expect(spec!.getByTestId('identity-sit')).toBeDisabled();

    // p2 离桌（点「观战」）
    await p2!.getByTestId('identity-spectate').click();
    await expect.poll(async () => role(p2!), { timeout: 10_000 }).toBe('spectator');

    // 空位出现，观战者可以上桌
    await expect
      .poll(async () => spec!.getByTestId('identity-sit').isEnabled(), { timeout: 10_000 })
      .toBe(true);

    await spec!.getByTestId('identity-sit').click();

    // 变成座位 2
    await expect.poll(async () => role(spec!), { timeout: 10_000 }).toBe('seat2');
    // 上桌后「上桌」变成当前状态（高亮），改点「观战」才能切回去
    await expect(spec!.getByTestId('identity-spectate')).toBeEnabled();

    expect(server?.summary('rm-4')?.seat2).toBe('观众');

    await spec!.screenshot({ path: join(SHOT_DIR, '26-room-sit.png'), fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('点「观战」把自己从座位切成观战', async ({ browser }) => {
    await startServer();
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto('/');

    await joinRoomAs(p, 'rm-5', '甲', 'play');
    await waitConnected(p);

    expect(await role(p)).toBe('seat1');
    // 坐在座位上时：「上桌」是当前高亮状态，「观战」可点
    await expect(p.getByTestId('identity-sit')).toBeDisabled();
    await expect(p.getByTestId('identity-spectate')).toBeEnabled();

    await p.getByTestId('identity-spectate').click();

    await expect.poll(async () => role(p), { timeout: 10_000 }).toBe('spectator');
    await expect(p.getByTestId('identity-sit')).toBeEnabled();
    await expect(p.locator('[data-testid="lobby"] [data-testid="spectator-badge"]')).toBeVisible();

    await ctx.close();
  });

  test('**对局已开始也能中途加入观战**', async ({ browser }) => {
    await startServer();
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, late] = await Promise.all(ctxs.map((c) => c.newPage()));
    for (const p of [p1, p2, late]) await p!.goto('/');

    await joinRoomAs(p1!, 'rm-6', '甲', 'play');
    await joinRoomAs(p2!, 'rm-6', '乙', 'play');
    await waitConnected(p1!);
    await waitConnected(p2!);

    // 走一步
    await passLobby(p1!, p2!);
    await p1!.getByTestId('cell-1-1').click();
    await expect
      .poll(
        async () =>
          p2!.evaluate(() => {
            const w = window as unknown as { __jiugong: { getActionCount: () => number } };
            return w.__jiugong.getActionCount();
          }),
        { timeout: 10_000 },
      )
      .toBe(1);

    // 中途加入观战
    await joinRoomAs(late!, 'rm-6', '迟到观众', 'spectate');
    await waitConnected(late!);

    // 应看到当前进度（不是空盘）
    const picked = await late!.evaluate(() => {
      const w = window as unknown as { __jiugong: { getState: () => { moveCount: number; cells: number[] } } };
      return { moveCount: w.__jiugong.getState().moveCount, first: w.__jiugong.getState().cells[0] };
    });
    expect(picked.moveCount, '应看到已走的步数').toBeGreaterThanOrEqual(1);
    expect(picked.first, '应看到盘上已有的子').toBe(1);

    for (const c of ctxs) await c.close();
  });

  test('不同房号互不干扰', async ({ browser }) => {
    await startServer();
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [a1, a2, other] = await Promise.all(ctxs.map((c) => c.newPage()));
    for (const p of [a1, a2, other]) await p!.goto('/');

    await joinRoomAs(a1!, 'roomA', '甲', 'play');
    await joinRoomAs(a2!, 'roomA', '乙', 'play');
    await joinRoomAs(other!, 'roomB', '丙', 'play');
    await waitConnected(a1!);
    await waitConnected(a2!);
    await waitConnected(other!);

    // roomB 的人看不到 roomA 的座位
    await expect(other!.getByTestId('seat-bar')).toContainText('丙');
    await expect(other!.getByTestId('seat-bar')).not.toContainText('甲');

    for (const c of ctxs) await c.close();
  });
});
