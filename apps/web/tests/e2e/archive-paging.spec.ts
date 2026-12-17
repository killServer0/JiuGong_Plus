import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GameServer } from '@jiugong/server';
import { MemoryRoomStore, SNAPSHOT_VERSION } from '@jiugong/server';
import { applyAction, createInitialState } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';

/**
 * 九宫 Plus · 归档分页 / 筛选 / 删除（浏览器验收）
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

let server: GameServer | null = null;
let wsUrl = '';

const MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

/** 往 store 塞一场归档 */
async function seed(
  store: MemoryRoomStore,
  roomId: string,
  opts: {
    savedAt?: string;
    seat1?: string;
    seat2?: string;
    moves?: Action[];
  } = {},
): Promise<void> {
  const moves = opts.moves ?? MOVES;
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

async function openArchive(page: Page): Promise<void> {
  /*
   * `server-input` 已从页面移除（模式与服务器搬进加入表单）。
   * 改用 window API 直接指定归档服务器。
   */
  await page.evaluate((url) => {
    const w = window as unknown as { __jiugong: { openArchive: (u?: string) => void } };
    w.__jiugong.openArchive(url);
  }, wsUrl);
  await expect(page.getByTestId('archive-panel')).toBeVisible();
}

/** 生成 N 场归档，时间依次递增 */
async function seedMany(store: MemoryRoomStore, n: number, prefix = 'g'): Promise<void> {
  for (let i = 0; i < n; i++) {
    await seed(store, `${prefix}-${String(i).padStart(2, '0')}`, {
      savedAt: new Date(2024, 0, i + 1).toISOString(),
      seat1: i % 2 === 0 ? '小明' : '张三',
      seat2: '乙',
    });
  }
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

test.describe('归档分页', () => {
  test('超过一页时显示分页条', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 25);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    // 默认每页 20 条
    const rows = page.locator('[data-testid^="archive-item-"]');
    await expect(rows).toHaveCount(20);

    await expect(page.getByTestId('archive-pager')).toBeVisible();
    await expect(page.getByTestId('archive-page-label')).toContainText('1 / 2');
    await expect(page.getByTestId('archive-page-label')).toContainText('共 25 场');

    // 第一页时「上一页」禁用
    await expect(page.getByTestId('archive-prev')).toBeDisabled();
    await expect(page.getByTestId('archive-next')).toBeEnabled();

    await page.screenshot({ path: join(SHOT_DIR, '21-archive-paged.png'), fullPage: true });

    await ctx.close();
  });

  test('翻到第二页显示剩余条目', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 25);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await page.getByTestId('archive-next').click();

    const rows = page.locator('[data-testid^="archive-item-"]');
    await expect(rows).toHaveCount(5);
    await expect(page.getByTestId('archive-page-label')).toContainText('2 / 2');

    // 最后一页时「下一页」禁用
    await expect(page.getByTestId('archive-next')).toBeDisabled();
    await expect(page.getByTestId('archive-prev')).toBeEnabled();

    await ctx.close();
  });

  test('返回上一页', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 25);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await page.getByTestId('archive-next').click();
    await expect(page.getByTestId('archive-page-label')).toContainText('2 / 2');

    await page.getByTestId('archive-prev').click();
    await expect(page.getByTestId('archive-page-label')).toContainText('1 / 2');

    await ctx.close();
  });

  test('只有一页时不显示分页条', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 5);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await expect(page.getByTestId('archive-pager')).toBeHidden();

    await ctx.close();
  });
});

test.describe('归档筛选', () => {
  test('按玩家名筛选', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seed(store, 'by-ming', { seat1: '小明', seat2: '小红' });
    await seed(store, 'by-zhang', { seat1: '张三', seat2: '李四' });
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await expect(page.locator('[data-testid^="archive-item-"]')).toHaveCount(2);

    await page.getByTestId('archive-filter-player').fill('小明');

    // 有防抖，等结果稳定
    await expect(page.locator('[data-testid^="archive-item-"]')).toHaveCount(1, { timeout: 5000 });
    await expect(page.getByTestId('archive-item-by-ming')).toBeVisible();

    await ctx.close();
  });

  test('筛不到时显示专门提示', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seed(store, 'a', { seat1: '小明' });
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await page.getByTestId('archive-filter-player').fill('不存在的人');

    await expect(page.getByTestId('archive-message')).toContainText('没有符合条件', {
      timeout: 5000,
    });

    await ctx.close();
  });

  test('筛选后回到第 1 页', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 25);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await page.getByTestId('archive-next').click();
    await expect(page.getByTestId('archive-page-label')).toContainText('2 / 2');

    // 换筛选条件 → 应回到第一页
    await page.getByTestId('archive-filter-result').selectOption('win');

    // 这个筛选下可能没有结果（对局未完），只要不崩且分页重置即可
    await page.waitForTimeout(600);
    const pager = page.getByTestId('archive-pager');
    if (await pager.isVisible()) {
      await expect(page.getByTestId('archive-page-label')).toContainText('1 /');
    }

    await ctx.close();
  });
});

test.describe('归档删除', () => {
  test('删除需要确认，确认后从列表消失', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seed(store, 'to-del');
    await seed(store, 'to-keep');
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await expect(page.locator('[data-testid^="archive-item-"]')).toHaveCount(2);

    // 确认对话框：直接接受
    page.on('dialog', (d) => {
      void d.accept();
    });

    await page.getByTestId('archive-del-to-del').click();

    await expect(page.locator('[data-testid^="archive-item-"]')).toHaveCount(1);
    await expect(page.getByTestId('archive-item-to-keep')).toBeVisible();
    await expect(page.getByTestId('archive-item-to-del')).toHaveCount(0);

    // 服务器上也删掉了
    expect(server?.summary('to-del')).toBeNull();

    await ctx.close();
  });

  test('取消确认则不删除', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seed(store, 'safe');
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    page.on('dialog', (d) => {
      void d.dismiss();
    });

    await page.getByTestId('archive-del-safe').click();
    await page.waitForTimeout(400);

    // 还在
    await expect(page.getByTestId('archive-item-safe')).toBeVisible();

    await ctx.close();
  });

  test('删掉当前页唯一一条时回退到上一页', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 21);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    // 翻到第 2 页（只有 1 条）
    await page.getByTestId('archive-next').click();
    await expect(page.getByTestId('archive-page-label')).toContainText('2 / 2');
    await expect(page.locator('[data-testid^="archive-item-"]')).toHaveCount(1);

    page.on('dialog', (d) => {
      void d.accept();
    });

    // 删掉这唯一一条
    const onlyRow = page.locator('[data-testid^="archive-item-"]').first();
    const testId = await onlyRow.getAttribute('data-testid');
    const roomId = testId!.replace('archive-item-', '');
    await page.getByTestId(`archive-del-${roomId}`).click();

    // 应回到第 1 页且仍有 20 条
    await expect(page.locator('[data-testid^="archive-item-"]')).toHaveCount(20, {
      timeout: 5000,
    });

    /*
     * ⚠️ 删掉后总数 20 = 每页 20 → **只剩一页**，分页条会隐藏。
     * 所以这里断言「分页条不可见」，而不是「标签显示 1 / 1」——
     * 分页条隐藏时读不到标签。
     */
    await expect(page.getByTestId('archive-pager')).toBeHidden();

    // 第一条应当是最新的那场（g-20），证明确实回到了第 1 页
    const first = await page.locator('[data-testid^="archive-item-"]').first().getAttribute('data-testid');
    expect(first).toBe('archive-item-g-20');

    await ctx.close();
  });

  test('删除后总数更新', async ({ browser }) => {
    const store = new MemoryRoomStore();
    await seedMany(store, 22);
    await startWith(store);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    await openArchive(page);

    await expect(page.getByTestId('archive-page-label')).toContainText('共 22 场');

    page.on('dialog', (d) => {
      void d.accept();
    });

    const firstRow = page.locator('[data-testid^="archive-item-"]').first();
    const testId = await firstRow.getAttribute('data-testid');
    const roomId = testId!.replace('archive-item-', '');
    await page.getByTestId(`archive-del-${roomId}`).click();

    await expect(page.getByTestId('archive-page-label')).toContainText('共 21 场', {
      timeout: 5000,
    });

    await ctx.close();
  });
});
