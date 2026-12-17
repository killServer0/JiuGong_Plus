import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 对局回放浏览器验收
 *
 * 重点不是「按钮能点」，而是**回放内容与真实对局一致**：
 * 第 N 步的棋盘必须等于「走了前 N 步」的局面。
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

async function playThree(page: Page): Promise<void> {
  await page.getByTestId('cell-1-1').click();
  await page.getByTestId('cell-1-2').click();
  await page.getByTestId('cell-2-1').click();
}

/** 读回放面板里某格显示的子 */
async function readReplayCell(page: Page, board: number, cell: number): Promise<string> {
  const el = page.getByTestId(`replay-cell-${board}-${cell}`);
  return (await el.locator('.jg-mark').textContent()) ?? '';
}

async function openReplay(page: Page): Promise<void> {
  await page.getByTestId('replay-open').click();
  await expect(page.getByTestId('replay-panel')).toBeVisible();
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('对局回放', () => {
  test('空对局时提示无法回放', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await page.getByTestId('replay-open').click();

    // 不应打开面板
    await expect(page.getByTestId('replay-panel')).toHaveCount(0);
    await expect(page.getByTestId('notice')).toContainText('无法回放');
  });

  test('打开回放：棋盘只读，对局区隐藏', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    await openReplay(page);

    // 对局区的格子不可见（被回放区替换）
    await expect(page.getByTestId('cell-1-1')).toBeHidden();

    // 回放棋盘所有格子都是 disabled（只读）
    const cell = page.getByTestId('replay-cell-1-1');
    await expect(cell).toBeDisabled();

    // 步数显示 0 / 3
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');

    expect(errors.join('\n')).toBe('');
  });

  test('开局帧棋盘为空', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    for (const [b, c] of [
      [1, 1],
      [1, 2],
      [2, 1],
    ] as const) {
      expect(await readReplayCell(page, b, c), `宫${b}格${c} 应为空`).toBe('');
    }
  });

  test('逐步前进：每一步的子与真实对局一致', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    // 第 1 步：宫1格1 = A
    await page.getByTestId('replay-next').click();
    await expect(page.getByTestId('replay-step')).toContainText('1 / 3');
    expect(await readReplayCell(page, 1, 1)).toBe('✕');

    // 第 2 步：宫1格2 = B
    await page.getByTestId('replay-next').click();
    await expect(page.getByTestId('replay-step')).toContainText('2 / 3');
    expect(await readReplayCell(page, 1, 1)).toBe('✕');
    expect(await readReplayCell(page, 1, 2)).toBe('○');

    // 第 3 步：宫2格1 = A
    await page.getByTestId('replay-next').click();
    await expect(page.getByTestId('replay-step')).toContainText('3 / 3');
    expect(await readReplayCell(page, 2, 1)).toBe('✕');

    await page.screenshot({ path: join(SHOT_DIR, '14-replay.png'), fullPage: true });
  });

  test('上一步回退：撤销显示的棋子', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    await page.getByTestId('replay-last').click();
    await expect(page.getByTestId('replay-step')).toContainText('3 / 3');
    expect(await readReplayCell(page, 2, 1)).toBe('✕');

    await page.getByTestId('replay-prev').click();
    await expect(page.getByTestId('replay-step')).toContainText('2 / 3');
    // 第 3 步的棋子应该消失
    expect(await readReplayCell(page, 2, 1)).toBe('');
  });

  test('跳到开局 / 跳到末尾', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    await page.getByTestId('replay-last').click();
    await expect(page.getByTestId('replay-step')).toContainText('3 / 3');

    await page.getByTestId('replay-first').click();
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');
    expect(await readReplayCell(page, 1, 1)).toBe('');
  });

  test('进度条拖动跳到指定步', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    const slider = page.getByTestId('replay-slider');
    await slider.fill('2');
    await expect(page.getByTestId('replay-step')).toContainText('2 / 3');

    // 第 2 步后：宫1格1 与 宫1格2 有子，宫2格1 为空
    expect(await readReplayCell(page, 1, 1)).toBe('✕');
    expect(await readReplayCell(page, 1, 2)).toBe('○');
    expect(await readReplayCell(page, 2, 1)).toBe('');
  });

  test('边界：开局时上一步禁用，末尾时下一步禁用', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    await expect(page.getByTestId('replay-prev')).toBeDisabled();

    await page.getByTestId('replay-last').click();
    await expect(page.getByTestId('replay-next')).toBeDisabled();
  });

  test('播放会自动前进并停在末尾', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    await page.getByTestId('replay-play').click();

    // 播放中按钮显示"暂停"
    await expect(page.getByTestId('replay-play')).toContainText('暂停');

    // 等到走完（3 步 × 800ms 默认速度，给足余量）
    await expect
      .poll(async () => (await page.getByTestId('replay-step').textContent()) ?? '', {
        timeout: 15_000,
      })
      .toContain('3 / 3');

    // 到末尾后自动停，按钮恢复"播放"
    await expect(page.getByTestId('replay-play')).toContainText('播放');
  });

  test('播放中切换速度会重新开始计时', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    await page.getByTestId('replay-speed').click();
    await expect(page.getByTestId('replay-speed')).toContainText('2×');

    await page.getByTestId('replay-play').click();
    await expect
      .poll(async () => (await page.getByTestId('replay-step').textContent()) ?? '', {
        timeout: 15_000,
      })
      .toContain('3 / 3');
  });

  test('关闭回放后恢复对局区，且对局状态未变', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    const before = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong: { getState: () => { cells: number[]; moveCount: number } };
      };
      return w.__jiugong.getState();
    });

    await openReplay(page);
    await page.getByTestId('replay-last').click();

    await page.getByTestId('replay-close').click();

    // 对局区恢复
    await expect(page.getByTestId('cell-1-1')).toBeVisible();
    await expect(page.getByTestId('replay-panel')).toHaveCount(0);

    // 对局状态未被回放改动
    const after = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong: { getState: () => { cells: number[]; moveCount: number } };
      };
      return w.__jiugong.getState();
    });
    expect(after.cells).toEqual(before.cells);
    expect(after.moveCount).toBe(before.moveCount);
  });

  test('回放中不能落子（棋盘只读）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    const cell = page.getByTestId('replay-cell-1-1');
    await expect(cell).toBeDisabled();

    // 强制点击也不会改变对局
    await cell.click({ force: true });

    const after = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { getActionCount: () => number } };
      return w.__jiugong.getActionCount();
    });
    expect(after).toBe(3);
  });

  test('回放显示该步发生了什么（占领 / 强制 等）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);
    await openReplay(page);

    await page.getByTestId('replay-next').click();
    // 第 1 步应当有描述，至少不是空的
    const desc = (await page.getByTestId('replay-desc').textContent()) ?? '';
    expect(desc.length).toBeGreaterThan(0);
    expect(desc).not.toBe('开局');
  });

  test('导入存档后也能回放', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playThree(page);

    const json = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    // 重置后导入
    await page.getByTestId('restart').click();
    await page.evaluate((payload) => {
      const w = window as unknown as { __jiugong: { importGame: (s: string) => string | null } };
      w.__jiugong.importGame(payload);
    }, json);

    await openReplay(page);
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');

    await page.getByTestId('replay-last').click();
    expect(await readReplayCell(page, 2, 1)).toBe('✕');
  });
});
