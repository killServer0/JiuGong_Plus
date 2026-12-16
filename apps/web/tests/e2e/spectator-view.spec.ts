import { expect, test, type Page } from '@playwright/test';
import { passLobby, joinByForm } from './lobby-helpers.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';

/**
 * 九宫 Plus · 观战者视角
 *
 * 观战者与玩家的界面必须**可区分**：
 *   - 一眼看出自己在观战（不是轮到自己）
 *   - 能看到还有谁在看（名单而非只有数字）
 *   - 棋盘是只读的（视觉 + 行为）
 *   - 玩家则只看到人数，不该被观战条干扰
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

async function joinAs(page: Page, room: string, name: string, spectator: boolean): Promise<void> {
  /*
   * 观战意图在**加入表单里**勾选。
   *
   * 旧的「先连上、再勾顶部 spectator-toggle」不再可行：
   * 那个复选框在游戏界面里，房间阶段是隐藏的，setChecked 会一直等。
   */
  await joinByForm(page, url, room, name, spectator);
  await page.waitForTimeout(250);
}

async function waitConnected(page: Page): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
    .toContain('connected');
}

test.beforeAll(async () => {
  mkdirSync(SHOT_DIR, { recursive: true });
  await startServer();
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('观战者视角', () => {
  test('观战者看到「观战中 · 只读」徽章', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS = await browser.newContext();
    const p = await ctxP.newPage();
    const s = await ctxS.newPage();

    await p.goto('/');
    await s.goto('/');
    await joinAs(p, 'sv-1', '玩家甲', false);
    await joinAs(s, 'sv-1', '观众乙', true);
    await waitConnected(p);
    await waitConnected(s);

    /*
     * 待人对局阶段（waiting）就是房间界面 —— 观战徽章在这里。
     *
     * 以前徽章长在棋盘的状态条上，必须先开一局才看得到；
     * 现在房间界面独立，进房就能确认「我在观战」。
     */
    const badge = s.locator('[data-testid="lobby"] [data-testid="spectator-badge"]');
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('观战');

    await ctxP.close();
    await ctxS.close();
  });

  test('玩家看不到「观战中」徽章', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS = await browser.newContext();
    const p = await ctxP.newPage();
    const s = await ctxS.newPage();

    await p.goto('/');
    await s.goto('/');
    await joinAs(p, 'sv-2', '玩家甲', false);
    await joinAs(s, 'sv-2', '观众乙', true);
    await waitConnected(p);
    await waitConnected(s);

    /*
     * 玩家在房间界面里能看到观战者名单，但**没有**「你在观战」徽章。
     *
     * 房间界面的观战行会把名字列出来（`lobby-spectators`），
     * 而那个「你在观战」徽章只给观战者本人。
     */
    await expect(p.getByTestId('lobby-spectators')).toBeVisible();
    await expect(p.getByTestId('lobby-spectators')).toContainText('观众乙');
    await expect(p.locator('[data-testid="lobby"] [data-testid="spectator-badge"]')).toHaveCount(0);

    await ctxP.close();
    await ctxS.close();
  });

  test('观战者能看到其他观战者的名字', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS1 = await browser.newContext();
    const ctxS2 = await browser.newContext();
    const p = await ctxP.newPage();
    const s1 = await ctxS1.newPage();
    const s2 = await ctxS2.newPage();

    await p.goto('/');
    await s1.goto('/');
    await s2.goto('/');
    await joinAs(p, 'sv-3', '玩家甲', false);
    await joinAs(s1, 'sv-3', '观众一号', true);
    await waitConnected(p);
    await waitConnected(s1);

    // 第二个观战者进来
    await joinAs(s2, 'sv-3', '观众二号', true);
    await waitConnected(s2);

    // 第一个观战者应当看到两个人的名字
    await expect
      .poll(async () => (await s1.getByTestId('spectator-count').textContent()) ?? '', {
        timeout: 10_000,
      })
      .toContain('观众一号');
    await expect(s1.getByTestId('spectator-count')).toContainText('观众二号');
    await expect(s1.getByTestId('spectator-count')).toContainText('2 人');

    await ctxP.close();
    await ctxS1.close();
    await ctxS2.close();
  });

  test('玩家只看到人数，不列名单', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS1 = await browser.newContext();
    const ctxS2 = await browser.newContext();
    const p = await ctxP.newPage();
    const s1 = await ctxS1.newPage();
    const s2 = await ctxS2.newPage();

    await p.goto('/');
    await s1.goto('/');
    await s2.goto('/');
    await joinAs(p, 'sv-4', '玩家甲', false);
    await joinAs(s1, 'sv-4', '观众一号', true);
    await joinAs(s2, 'sv-4', '观众二号', true);
    await waitConnected(p);
    await waitConnected(s1);
    await waitConnected(s2);

    await expect
      .poll(async () => (await p.getByTestId('spectator-count').textContent()) ?? '', {
        timeout: 10_000,
      })
      .toContain('2 人观战');

    // 玩家那边不该出现具体名字（避免干扰对局）
    const text = (await p.getByTestId('spectator-count').textContent()) ?? '';
    expect(text).not.toContain('观众一号');

    await ctxP.close();
    await ctxS1.close();
    await ctxS2.close();
  });

  test('观战时棋盘有只读标记', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS = await browser.newContext();
    const p = await ctxP.newPage();
    const s = await ctxS.newPage();

    await p.goto('/');
    await s.goto('/');
    await joinAs(p, 'sv-5', '玩家甲', false);
    await joinAs(s, 'sv-5', '观众乙', true);
    await waitConnected(p);
    await waitConnected(s);

    const readOnly = await s.evaluate(() => {
      const board = document.querySelector('.jg-board');
      return board?.getAttribute('data-readonly');
    });
    expect(readOnly).toBe('true');

    // 玩家那边是 false
    const playerReadOnly = await p.evaluate(() => {
      const board = document.querySelector('.jg-board');
      return board?.getAttribute('data-readonly');
    });
    expect(playerReadOnly).toBe('false');

    await ctxP.close();
    await ctxS.close();
  });

  test('观战者状态条带观战标识', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS = await browser.newContext();
    const p = await ctxP.newPage();
    const s = await ctxS.newPage();

    await p.goto('/');
    await s.goto('/');
    await joinAs(p, 'sv-6', '玩家甲', false);
    await joinAs(s, 'sv-6', '观众乙', true);
    await waitConnected(p);
    await waitConnected(s);

    // 观战者状态条前缀「观战」
    const specStatus = (await s.locator('.jg-status').textContent()) ?? '';
    expect(specStatus).toContain('观战');

    const playerStatus = (await p.locator('.jg-status').textContent()) ?? '';
    expect(playerStatus).not.toContain('观战');

    // data 属性也应区分
    const specFlag = await s.evaluate(() =>
      document.querySelector('.jg-status')?.getAttribute('data-spectator'),
    );
    expect(specFlag).toBe('true');

    await ctxP.close();
    await ctxS.close();
  });

  test('观战者能看到对局进度更新', async ({ browser }) => {
    const ctxP1 = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxS = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const p2 = await ctxP2.newPage();
    const s = await ctxS.newPage();

    await p1.goto('/');
    await p2.goto('/');
    await s.goto('/');
    await joinAs(p1, 'sv-7', '玩家甲', false);
    await joinAs(p2, 'sv-7', '玩家乙', false);
    await joinAs(s, 'sv-7', '观众丙', true);
    await waitConnected(p1);
    await waitConnected(p2);
    await waitConnected(s);

    // 观战者初始状态：A 落子
    await expect(s.locator('.jg-status')).toContainText('A 落子');

    await passLobby(p1, p2); // 穿过大厅进 playing
    await p1.getByTestId('cell-1-1').click();

    // 落子后应变成 B 落子 + 强制宫
    await expect
      .poll(async () => (await s.locator('.jg-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('B 落子');

    await ctxP1.close();
    await ctxP2.close();
    await ctxS.close();
  });

  test('观战者点击棋盘不会改变对局', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxS = await browser.newContext();
    const p = await ctxP.newPage();
    const p2 = await ctxP2.newPage();
    const s = await ctxS.newPage();

    await p.goto('/');
    await p2.goto('/');
    await s.goto('/');
    await joinAs(p, 'sv-8', '玩家甲', false);
    await joinAs(p2, 'sv-8', '玩家丙', false);
    await joinAs(s, 'sv-8', '观众乙', true);
    await waitConnected(p);
    await waitConnected(p2);
    await waitConnected(s);

    /*
     * 需要**两个玩家**才能开局（观战者不能点准备）。
     * 穿过大厅用 p（座位1）和 p2（座位2），观战者 s 只是在旁看。
     */
    await passLobby(p, p2);

    // 观战者点棋盘
    await s.getByTestId('cell-1-1').click({ force: true });
    await s.waitForTimeout(500);

    // 服务器上没有任何动作
    expect(server?.summary('sv-8')?.actionCount).toBe(0);

    await ctxP.close();
    await ctxP2.close();
    await ctxS.close();
  });

  test('只有自己在看时显示「只有你在看」', async ({ browser }) => {
    const ctxP = await browser.newContext();
    const ctxS = await browser.newContext();
    const p = await ctxP.newPage();
    const s = await ctxS.newPage();

    await p.goto('/');
    await s.goto('/');
    await joinAs(p, 'sv-9', '玩家甲', false);
    await joinAs(s, 'sv-9', '唯一观众', true);
    await waitConnected(p);
    await waitConnected(s);

    await expect(s.getByTestId('spectator-count')).toContainText('只有你在看');

    await ctxP.close();
    await ctxS.close();
  });

  test('观战视角截图留档', async ({ browser }) => {
    const ctxP1 = await browser.newContext();
    const ctxP2 = await browser.newContext();
    const ctxS = await browser.newContext();
    const p1 = await ctxP1.newPage();
    const p2 = await ctxP2.newPage();
    const s = await ctxS.newPage();

    await p1.goto('/');
    await p2.goto('/');
    await s.goto('/');
    await joinAs(p1, 'sv-shot', '玩家甲', false);
    await joinAs(p2, 'sv-shot', '玩家乙', false);
    await joinAs(s, 'sv-shot', '观众丙', true);
    await waitConnected(p1);
    await waitConnected(p2);
    await waitConnected(s);

    await passLobby(p1, p2); // 穿过大厅进 playing
    await p1.getByTestId('cell-1-1').click();
    await expect
      .poll(async () => (await s.locator('.jg-status').textContent()) ?? '', { timeout: 10_000 })
      .toContain('B 落子');

    await s.screenshot({ path: join(SHOT_DIR, '24-spectator-view.png'), fullPage: true });

    await ctxP1.close();
    await ctxP2.close();
    await ctxS.close();
  });
});
