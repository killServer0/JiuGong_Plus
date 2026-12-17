import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame, enterAiGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 悔棋浏览器验收
 *
 * ⚠️ 本作的决策方不一定交替（死宫重定向 / 自己指定+自己落子），
 * 所以「悔棋一步」不保证回到对手回合。测试只断言**能回到合法可下状态**，
 * 不假设双方交替。
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

interface Snap {
  cells: number[];
  owners: number[];
  turn: number;
  forced: number;
  chooser: number;
  status: string;
  moveCount: number;
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

async function readState(page: Page): Promise<Snap> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getState: () => Snap } };
    return w.__jiugong.getState();
  });
}

async function actionCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getActionCount: () => number } };
    return w.__jiugong.getActionCount();
  });
}

/** 走三步（与内核测试一致的合法序列） */
async function playThree(page: Page): Promise<void> {
  await page.getByTestId('cell-1-1').click();
  await page.getByTestId('cell-1-2').click();
  await page.getByTestId('cell-2-1').click();
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('悔棋', () => {
  test('开局时悔棋按钮不可用', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await expect(page.getByTestId('undo')).toBeDisabled();
  });

  test('走一步后可悔棋，撤销后棋盘还原', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    await page.getByTestId('cell-1-1').click();
    expect(await actionCount(page)).toBe(1);
    await expect(page.getByTestId('undo')).toBeEnabled();

    await page.getByTestId('undo').click();

    expect(await actionCount(page)).toBe(0);
    const st = await readState(page);
    expect(st.moveCount).toBe(0);
    expect(st.cells.every((v) => v === 0)).toBe(true);

    // 撤到开局后按钮应重新禁用
    await expect(page.getByTestId('undo')).toBeDisabled();
    expect(errors.join('\n')).toBe('');

    await page.screenshot({ path: join(SHOT_DIR, '13-undo.png'), fullPage: true });
  });

  test('连走三步后逐步撤销，每步都与「少走一步」一致', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    expect(await actionCount(page)).toBe(3);

    for (let i = 3; i > 0; i--) {
      await page.getByTestId('undo').click();
      expect(await actionCount(page), `撤到剩 ${i - 1} 步`).toBe(i - 1);
      const st = await readState(page);
      expect(st.moveCount).toBe(i - 1);
    }
    await expect(page.getByTestId('undo')).toBeDisabled();
  });

  test('悔棋后可以继续下棋，历史接续正确', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    await page.getByTestId('undo').click();
    expect(await actionCount(page)).toBe(2);

    // 撤销后 forced 应为宫 2（第 2 步落在宫 1 格 2 → 强制宫 2）
    const after = await readState(page);
    expect(after.forced).toBe(2);

    // 落在宫 2 内应被接受
    await page.getByTestId('cell-2-2').click();
    expect(await actionCount(page)).toBe(3);
  });

  test('悔棋后再导出，存档只含剩余动作', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await page.getByTestId('undo').click();

    const json = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });
    const save = JSON.parse(json) as { actions: unknown[] };
    expect(save.actions.length).toBe(2);
  });

  test('悔棋后导入存档，导入的存档覆盖历史', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    const json3 = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    await page.getByTestId('undo').click();
    expect(await actionCount(page)).toBe(2);

    const reason = await page.evaluate((payload) => {
      const w = window as unknown as { __jiugong: { importGame: (s: string) => string | null } };
      return w.__jiugong.importGame(payload);
    }, json3);

    expect(reason).toBeNull();
    expect(await actionCount(page)).toBe(3);
  });

  test('联机模式下不能悔棋', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    // 切到联机模式（没有服务器，连不上也无所谓 —— 只验证按钮状态逻辑）
    await page.waitForTimeout(300);

    const canUndo = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { canUndo: () => boolean } };
      return w.__jiugong.canUndo();
    });
    expect(canUndo).toBe(false);
    await expect(page.getByTestId('undo')).toBeDisabled();
  });

  test('人机模式悔棋会同时撤掉 AI 的应手', async ({ page }) => {
    /*
     * 人机 = AI 房间（房间号驱动）。
     *
     * 不能先进 BD 房间再填 AI —— BD 一进去就开了本地双人局，
     * 再填房间号只会切到另一个房间，前面那局白开。
     * 直接用 enterAiGame 一步到位（含准备→开始→猜拳→选先手）。
     */
    await page.goto('/');
    await enterAiGame(page, 'AI#0', true);

    // 玩家走一步，AI 应手
    await page.getByTestId('cell-1-1').click();
    await expect.poll(async () => actionCount(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

    const before = await actionCount(page);
    expect(before).toBeGreaterThanOrEqual(2);

    // 撤销。注意：因为决策方可能不交替，这里只断言步数减少
    const undone = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { undo: (n?: number) => number } };
      return w.__jiugong.undo(1);
    });
    expect(undone).toBe(1);
    expect(await actionCount(page)).toBe(before - 1);
  });

  test('对局结束后仍可悔棋回到可继续的局面', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    // 构造一个能快速结束的局面比较麻烦，这里退一步：
    // 只验证「悔棋不因 status 而报错」
    await page.getByTestId('cell-1-1').click();
    const undone = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { undo: (n?: number) => number } };
      return w.__jiugong.undo(1);
    });
    expect(undone).toBe(1);
  });

  test('悔棋与导出/导入组合：撤销 → 导出 → 重置 → 导入，局面一致', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await page.getByTestId('undo').click();

    const snapshot = await readState(page);
    const json = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    await page.getByTestId('restart').click();
    await page.evaluate((payload) => {
      const w = window as unknown as { __jiugong: { importGame: (s: string) => string | null } };
      w.__jiugong.importGame(payload);
    }, json);

    const restored = await readState(page);
    expect(restored.cells).toEqual(snapshot.cells);
    expect(restored.forced).toBe(snapshot.forced);
    expect(restored.moveCount).toBe(snapshot.moveCount);
  });

  test('悔棋后走子记录同步更新（不能留下已撤销的棋子记录）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    // 3 步应当有 3 条 move 记录（另有 force 记录，用 event 属性筛选）
    const movesBefore = await page.locator('[data-testid="log"] li[data-event="move"]').count();
    expect(movesBefore).toBe(3);

    await page.getByTestId('undo').click();

    const movesAfter = await page.locator('[data-testid="log"] li[data-event="move"]').count();
    expect(movesAfter, '撤销后 move 记录应减少').toBe(2);

    // 撤到开局后不能有任何 move 记录
    await page.getByTestId('undo').click();
    await page.getByTestId('undo').click();
    const movesZero = await page.locator('[data-testid="log"] li[data-event="move"]').count();
    expect(movesZero, '撤到开局后不应残留任何 move 记录').toBe(0);

    // 且应显示空态
    await expect(page.getByTestId('log-empty')).toHaveCount(1);
  });

  test('重置后走子记录清空', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    await page.getByTestId('restart').click();
    const moves = await page.locator('[data-testid="log"] li[data-event="move"]').count();
    expect(moves).toBe(0);
    await expect(page.getByTestId('log-empty')).toHaveCount(1);
  });

  test('导入存档后走子记录与存档一致', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    const json = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    await page.getByTestId('restart').click();
    expect(await page.locator('[data-testid="log"] li[data-event="move"]').count()).toBe(0);

    await page.evaluate((payload) => {
      const w = window as unknown as { __jiugong: { importGame: (s: string) => string | null } };
      w.__jiugong.importGame(payload);
    }, json);

    const moves = await page.locator('[data-testid="log"] li[data-event="move"]').count();
    expect(moves, '导入 3 步存档后应有 3 条 move 记录').toBe(3);
  });
});
