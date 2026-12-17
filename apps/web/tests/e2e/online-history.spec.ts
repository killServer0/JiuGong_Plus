import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame } from './enter.js';
import { passLobby, joinByForm } from './lobby-helpers.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';

/**
 * 九宫 Plus · 联机对局的动作历史
 *
 * 联机模式下客户端**本地不预演**（apply() 直接 return），
 * 所以动作历史不能像单机那样在本地累积 —— 必须用服务器广播的动作流。
 *
 * 这个文件验证：联机局也能导出存档、回放本局。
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

async function goOnline(page: Page, room: string, name: string): Promise<void> {
  await joinByForm(page, url, room, name);
}

async function waitConnected(page: Page): Promise<void> {
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 10_000 })
    .toContain('connected');
}

async function actionCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getActionCount: () => number } };
    return w.__jiugong.getActionCount();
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

test.describe('联机对局的动作历史', () => {
  test('联机落子后，本地历史来自服务器（不再是 0）', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const errorsA = watchConsole(pageA);

    await pageA.goto('/');
    await pageB.goto('/');
    await goOnline(pageA, 'hist-1', '甲');
    await goOnline(pageB, 'hist-1', '乙');
    await waitConnected(pageA);
    await waitConnected(pageB);

    // 联机下本地不预演，落子前历史应为 0
    expect(await actionCount(pageA)).toBe(0);

    await passLobby(pageA, pageB); // 穿过大厅进 playing
    await pageA.getByTestId('cell-1-1').click();

    // 等服务器广播回来
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(1);
    // B 端也应看到同一份历史
    await expect.poll(async () => actionCount(pageB), { timeout: 10_000 }).toBe(1);

    expect(errorsA.join('\n')).toBe('');

    await ctxA.close();
    await ctxB.close();
  });

  test('联机局可以导出非空存档', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await pageA.goto('/');
    await pageB.goto('/');
    await goOnline(pageA, 'hist-2', '甲');
    await goOnline(pageB, 'hist-2', '乙');
    await waitConnected(pageA);
    await waitConnected(pageB);

    await passLobby(pageA, pageB); // 穿过大厅进 playing
    await pageA.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(1);

    const json = await pageA.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    const save = JSON.parse(json) as { actions: unknown[]; meta: { note?: string } };
    expect(save.actions.length, '联机局导出的存档不应为空').toBe(1);
    expect(save.meta.note ?? '').toContain('联机');

    await ctxA.close();
    await ctxB.close();
  });

  test('联机局可以回放本局', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await pageA.goto('/');
    await pageB.goto('/');
    await goOnline(pageA, 'hist-3', '甲');
    await goOnline(pageB, 'hist-3', '乙');
    await waitConnected(pageA);
    await waitConnected(pageB);

    // 走两步（甲一步，乙一步）
    await passLobby(pageA, pageB); // 穿过大厅进 playing
    await pageA.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(1);

    // 乙落子（受强制路由限制，应在宫 1 内）
    await pageB.getByTestId('cell-1-2').click();
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(2);

    // 甲打开回放
    await pageA.getByTestId('replay-open').click();
    await expect(pageA.getByTestId('replay-panel')).toBeVisible();
    await expect(pageA.getByTestId('replay-step')).toContainText('0 / 2');

    // 逐步验证
    await pageA.getByTestId('replay-next').click();
    const mark11 = await pageA.getByTestId('replay-cell-1-1').locator('.jg-mark').textContent();
    expect(mark11).toBe('✕');

    await pageA.getByTestId('replay-next').click();
    const mark12 = await pageA.getByTestId('replay-cell-1-2').locator('.jg-mark').textContent();
    expect(mark12).toBe('○');

    await pageA.screenshot({ path: join(SHOT_DIR, '16-online-replay.png'), fullPage: true });

    await ctxA.close();
    await ctxB.close();
  });

  test('联机局导出的存档可离线回放', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await pageA.goto('/');
    await pageB.goto('/');
    await goOnline(pageA, 'hist-4', '甲');
    await goOnline(pageB, 'hist-4', '乙');
    await waitConnected(pageA);
    await waitConnected(pageB);

    await passLobby(pageA, pageB); // 穿过大厅进 playing
    await pageA.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(1);

    const json = await pageA.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    // 用第三个页面（非联机）离线回放这份存档
    const ctxC = await browser.newContext();
    const pageC = await ctxC.newPage();
    await pageC.goto('/');
    /*
     * 离线回放页也要先进房间 —— 回放面板挂在棋盘区，
     * 停在加入表单时它是隐藏的。
     */
    await enterLocalGame(pageC);

    const reason = await pageC.evaluate((payload) => {
      const w = window as unknown as {
        __jiugong: { openReplayFromJson: (s: string) => string | null };
      };
      return w.__jiugong.openReplayFromJson(payload);
    }, json);

    expect(reason).toBeNull();
    await expect(pageC.getByTestId('replay-panel')).toBeVisible();
    await expect(pageC.getByTestId('replay-step')).toContainText('0 / 1');

    await ctxC.close();
    await ctxA.close();
    await ctxB.close();
  });

  test('联机历史与服务器动作流一致', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await pageA.goto('/');
    await pageB.goto('/');
    await goOnline(pageA, 'hist-5', '甲');
    await goOnline(pageB, 'hist-5', '乙');
    await waitConnected(pageA);
    await waitConnected(pageB);

    await passLobby(pageA, pageB); // 穿过大厅进 playing
    await pageA.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(1);
    await pageB.getByTestId('cell-1-2').click();
    await expect.poll(async () => actionCount(pageA), { timeout: 10_000 }).toBe(2);

    // 两个客户端看到的历史必须相同
    const a = await pageA.evaluate(() => {
      const w = window as unknown as { __jiugong: { getActions: () => unknown[] } };
      return w.__jiugong.getActions();
    });
    const b = await pageB.evaluate(() => {
      const w = window as unknown as { __jiugong: { getActions: () => unknown[] } };
      return w.__jiugong.getActions();
    });

    expect(a).toEqual(b);
    expect(a.length).toBe(2);

    await ctxA.close();
    await ctxB.close();
  });
});
