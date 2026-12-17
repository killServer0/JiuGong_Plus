import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';
import { MemoryRoomStore, SNAPSHOT_VERSION } from '@jiugong/server';
import { applyAction, createInitialState } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';

/**
 * 九宫 Plus · 归档浏览与回放（浏览器验收）
 *
 * 验证完整链路：
 *   服务器文件 → GET /archive → 列表渲染 → 点开 → GET /archive/:id
 *   → 内核校验 → 回放器
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let wsUrl = '';

const THREE_MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

async function seedArchive(
  store: MemoryRoomStore,
  roomId: string,
  moves: Action[],
  opts: { savedAt?: string; seat1?: string; seat2?: string } = {},
): Promise<void> {
  let state = createInitialState();
  for (const a of moves) state = applyAction(state, a).state;

  await store.save({
    version: SNAPSHOT_VERSION,
    roomId,
    seat1: { playerId: 'p1', name: opts.seat1 ?? '甲', online: false },
    seat2: { playerId: 'p2', name: opts.seat2 ?? '乙', online: false },
    actions: moves,
    state,
    nextSeq: moves.length,
    savedAt: opts.savedAt ?? new Date().toISOString(),
    finished: true,
  });
}

async function startWith(store: MemoryRoomStore): Promise<void> {
  server = new GameServer(0, { store });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  wsUrl = `ws://127.0.0.1:${port}`;
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

/** 打开归档面板（需要先填服务器地址） */
async function openArchive(page: Page): Promise<void> {
  /*
   * `server-input` 已从页面移除（模式与服务器搬进加入表单）。
   *
   * 改用 window API 直接指定归档服务器 —— 这条路径与用户点「历史对局」
   * 按钮走的是同一个 openArchive()，只是显式传了地址，不必先进房间。
   */
  await page.evaluate((url) => {
    const w = window as unknown as { __jiugong: { openArchive: (u?: string) => void } };
    w.__jiugong.openArchive(url);
  }, wsUrl);
  await expect(page.getByTestId('archive-panel')).toBeVisible();
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('归档浏览', () => {
  test('列出历史对局', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedArchive(store, 'game-a', THREE_MOVES, {
      savedAt: '2024-03-01T10:00:00Z',
      seat1: '小明',
      seat2: '小红',
    });
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);
    await expect(page.getByTestId('archive-list')).toBeVisible();
    await expect(page.getByTestId('archive-item-game-a')).toBeVisible();
    await expect(page.getByTestId('archive-item-game-a')).toContainText('小明 vs 小红');
    await expect(page.getByTestId('archive-item-game-a')).toContainText('3 步');

    expect(errors.join('\n')).toBe('');
    await page.screenshot({ path: join(SHOT_DIR, '19-archive-list.png'), fullPage: true });

    await ctx.close();
  });

  test('没有历史对局时显示提示', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);
    await expect(page.getByTestId('archive-message')).toContainText('还没有历史对局');

    await ctx.close();
  });

  test('按时间倒序排列（最新在前）', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedArchive(store, 'old', THREE_MOVES, { savedAt: '2020-01-01T00:00:00Z' });
    await seedArchive(store, 'new', THREE_MOVES, { savedAt: '2024-01-01T00:00:00Z' });
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);

    const rows = page.locator('[data-testid^="archive-item-"]');
    await expect(rows).toHaveCount(2);
    // 第一行应当是 new
    await expect(rows.first()).toHaveAttribute('data-testid', 'archive-item-new');

    await ctx.close();
  });

  test('点开一场进入回放，逐步可看', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedArchive(store, 'game-b', THREE_MOVES);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);

    await page.getByTestId('archive-item-game-b').click();

    await expect(page.getByTestId('replay-panel')).toBeVisible();
    await expect(page.getByTestId('replay-panel')).toContainText('归档回放');
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');

    // 逐步验证棋子位置
    await page.getByTestId('replay-next').click();
    const mark11 = await page.getByTestId('replay-cell-1-1').locator('.jg-mark').textContent();
    expect(mark11).toBe('✕');

    await page.getByTestId('replay-next').click();
    const mark12 = await page.getByTestId('replay-cell-1-2').locator('.jg-mark').textContent();
    expect(mark12).toBe('○');

    await page.getByTestId('replay-next').click();
    const mark21 = await page.getByTestId('replay-cell-2-1').locator('.jg-mark').textContent();
    expect(mark21).toBe('✕');
    await expect(page.getByTestId('replay-step')).toContainText('3 / 3');

    expect(errors.join('\n')).toBe('');
    await page.screenshot({ path: join(SHOT_DIR, '20-archive-replay.png'), fullPage: true });

    await ctx.close();
  });

  test('关闭回放回到列表（不重新加载）', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedArchive(store, 'game-c', THREE_MOVES);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);

    await page.getByTestId('archive-item-game-c').click();
    await expect(page.getByTestId('replay-panel')).toBeVisible();

    await page.getByTestId('replay-close').click();

    // 回到列表
    await expect(page.getByTestId('archive-list')).toBeVisible();
    await expect(page.getByTestId('archive-item-game-c')).toBeVisible();

    await ctx.close();
  });

  test('关闭归档面板恢复对局区', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedArchive(store, 'game-d', THREE_MOVES);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);

    await page.getByTestId('archive-close').click();

    await expect(page.getByTestId('archive-panel')).toHaveCount(0);
    await expect(page.getByTestId('cell-1-1')).toBeVisible();

    await ctx.close();
  });

  test('没有可用服务器地址时给出提示', async ({ page }) => {
    /*
     * 语义已变：`server-input` 从页面移除后，归档地址依次取
     *   显式传入 → 上次进房填的 → 默认地址
     * 所以「空着不填」不再触发提示（会回落到默认）。
     *
     * 现在只有**显式传空**才会提示 —— 这也是界面上的真实路径：
     * 用户没进过任何房间时，归档会用默认地址去请求，失败会显示加载失败。
     */
    await page.goto('/');
    await enterLocalGame(page);

    // 显式传空字符串 → 应提示需要服务器地址
    await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { openArchive: (u?: string) => void } };
      w.__jiugong.openArchive('');
    });

    await expect(page.getByTestId('archive-panel')).toHaveCount(0);
    await expect(page.getByTestId('notice')).toContainText('服务器地址');
  });

  test('服务端未启用持久化时给出说明', async ({ browser }) => {
    // 不传 store
    server = new GameServer(0);
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    wsUrl = `ws://127.0.0.1:${port}`;

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await enterLocalGame(page);
    await openArchive(page);
    await expect(page.getByTestId('archive-message')).toContainText('未启用持久化');

    await ctx.close();
  });

  test('服务器不可达时显示加载失败', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await enterLocalGame(page);
    // 指向一个不存在的端口
    await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { openArchive: (u?: string) => void } };
      w.__jiugong.openArchive('ws://127.0.0.1:1');
    });

    await expect(page.getByTestId('archive-message')).toContainText('加载失败', {
      timeout: 15_000,
    });

    await ctx.close();
  });

});
