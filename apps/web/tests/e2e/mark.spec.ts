import { test, expect, type Page } from '@playwright/test';
import { joinByForm } from './lobby-helpers.js';

/**
 * 宫占领标识验收
 *
 * 验证「宫被拿下后，上面盖一个大 ✕ / ○」。
 *
 * ## 为什么用固定走法而不是随机
 *
 * 随机走法要靠运气才能打出一个占领宫，测试会偶发失败。
 * 这里用内核 DFS 预先算出的**最短确定序列**：
 *
 *   A 宫1格2 → B(被迫)宫2格1
 *   A 宫1格3 → B(被迫)宫3格1
 *   A 宫1格1 → 宫1 的 1/2/3 成线 → A 占领宫1
 *
 * 既验证了标识，也顺带验证了 R3.1 的路由规则。
 */

const BASE = process.env['MARK_URL'] ?? 'http://127.0.0.1:5180';
const WS = 'ws://127.0.0.1:5181';

/** 确定序列：[board, cell] 交替 A/B/A/B/A */
const SEQUENCE: [number, number][] = [
  [1, 2],
  [2, 1],
  [1, 3],
  [3, 1],
  [1, 1],
];

/** 读状态 */
async function readState(page: Page): Promise<{
  owners: number[];
  forced: number;
  turn: number;
  status: string;
} | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong?: {
        getState?: () => { owners: number[]; forced: number; turn: number; status: string };
      };
    };
    return w.__jiugong?.getState?.() ?? null;
  });
}

/** 让「当前行棋方」点某个格 */
async function clickForCurrent(
  p1: Page,
  p2: Page,
  board: number,
  cell: number,
): Promise<void> {
  const s = await readState(p1);
  if (!s || s.status !== 'playing') return;
  const page = s.turn === 1 ? p1 : p2;
  await page.getByTestId(`cell-${board}-${cell}`).click();
  await p1.waitForTimeout(320);
}

test.describe('宫占领标识', () => {
  test('A 拿下宫 1 后显示大 ✕', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(500);
    }

    // ---- 进房 ----
    const room = 'mark-' + Date.now().toString().slice(-5);
    const join = async (page: Page, name: string): Promise<void> => {
      await joinByForm(page, WS, room, name);
      await page.waitForTimeout(400);
      await expect
        .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 15_000 })
        .toContain('connected');
    };

    await join(p1!, '甲');
    await join(p2!, '乙');
    await p1!.waitForTimeout(1000);

    // ---- 准备 → 开始 → 猜拳 → 选先手 ----
    await p1!.getByTestId('lobby-ready').click();
    await p2!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(1000);
    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1000);

    await p1!.getByTestId('rps-rock').click();
    await p1!.waitForTimeout(400);
    await p2!.getByTestId('rps-scissors').click();
    await p1!.waitForTimeout(1200);
    await p1!.getByTestId('rps-first').click(); // 甲先手
    await p1!.waitForTimeout(1200);

    expect((await readState(p1!))?.status).toBe('playing');

    // ---- 按确定序列走 ----
    for (const [board, cell] of SEQUENCE) {
      await clickForCurrent(p1!, p2!, board, cell);
    }

    const state = await readState(p1!);
    console.log('   owners=' + JSON.stringify(state?.owners));
    expect(state?.owners[0], '宫 1 应被 A 占领').toBe(1);

    // ---- 断言标识 ----
    const markText = await p1!.evaluate(() => {
      const el = document.querySelector('[data-testid="board-owner-1"]');
      return el?.textContent ?? null;
    });
    console.log('   宫1 标识: ' + JSON.stringify(markText));
    expect(markText, '占领宫应有大 ✕').toBe('✕');

    // 标识不拦截点击
    const pe = await p1!.evaluate(() => {
      const el = document.querySelector('[data-testid="board-owner-1"]') as HTMLElement | null;
      return el ? getComputedStyle(el).pointerEvents : null;
    });
    expect(pe, '标识不该拦截点击').toBe('none');

    // 标识字号要够大（> 40px），否则「大标识」名不副实
    const fontSize = await p1!.evaluate(() => {
      const el = document.querySelector('[data-testid="board-owner-1"]') as HTMLElement | null;
      return el ? parseFloat(getComputedStyle(el).fontSize) : 0;
    });
    console.log('   标识字号: ' + fontSize + 'px');
    expect(fontSize, '标识字号应 > 40px').toBeGreaterThan(40);

    // 未占领的宫不该有标识
    const emptyMark = await p1!.evaluate(() => {
      const el = document.querySelector('[data-testid="board-owner-5"]');
      return el?.textContent ?? null;
    });
    expect(emptyMark, '空宫不该有标识').toBe('');

    await p1!.screenshot({ path: 'screenshots/mark-owned.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });
});
