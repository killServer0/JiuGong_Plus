import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 存档直接回放
 *
 * 与「导入对局」的区别：
 *   - 导入：**接管**当前对局（历史被替换）
 *   - 回放存档：只读，**不碰**当前对局
 *
 * 这个区别是本文件的核心断言。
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

async function readState(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong: { getState: () => { cells: number[]; moveCount: number; status: string } };
    };
    return w.__jiugong.getState();
  });
}

async function actionCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getActionCount: () => number } };
    return w.__jiugong.getActionCount();
  });
}

/** 走三步并导出存档 */
async function makeSave(page: Page): Promise<string> {
  await page.getByTestId('cell-1-1').click();
  await page.getByTestId('cell-1-2').click();
  await page.getByTestId('cell-2-1').click();
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { exportGame: () => string } };
    return w.__jiugong.exportGame();
  });
}

async function readReplayCell(page: Page, board: number, cell: number): Promise<string> {
  const el = page.getByTestId(`replay-cell-${board}-${cell}`);
  return (await el.locator('.jg-mark').textContent()) ?? '';
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('存档直接回放', () => {
  test('打开存档回放：进入回放面板，标题标明是存档', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    const json = await makeSave(page);

    // 重置到空对局，证明回放不依赖当前对局
    await page.getByTestId('restart').click();
    expect(await actionCount(page)).toBe(0);

    await page.getByTestId('replay-file-input').setInputFiles({
      name: 'game.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json, 'utf8'),
    });

    await expect(page.getByTestId('replay-panel')).toBeVisible();
    await expect(page.getByTestId('replay-panel')).toContainText('存档回放');
    await expect(page.getByTestId('replay-panel')).toContainText('game.json');
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');

    expect(errors.join('\n')).toBe('');
    await page.screenshot({ path: join(SHOT_DIR, '15-replay-from-file.png'), fullPage: true });
  });

  test('回放存档的每一步与存档内容一致', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const json = await makeSave(page);

    await page.getByTestId('restart').click();
    await page.getByTestId('replay-file-input').setInputFiles({
      name: 'game.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json, 'utf8'),
    });

    // 开局帧
    expect(await readReplayCell(page, 1, 1)).toBe('');

    // 逐步验证
    await page.getByTestId('replay-next').click();
    expect(await readReplayCell(page, 1, 1)).toBe('✕');

    await page.getByTestId('replay-next').click();
    expect(await readReplayCell(page, 1, 2)).toBe('○');

    await page.getByTestId('replay-next').click();
    expect(await readReplayCell(page, 2, 1)).toBe('✕');
    await expect(page.getByTestId('replay-step')).toContainText('3 / 3');
  });

  test('回放存档**不改动**当前对局（与导入的区别）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    // 先走两步，作为「当前对局」
    await page.getByTestId('cell-1-1').click();
    await page.getByTestId('cell-1-2').click();
    const before = await readState(page);
    expect(before.moveCount).toBe(2);

    // 用一个**不同**的 3 步存档来回放
    const otherJson = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { exportGame: () => string } };
      return w.__jiugong.exportGame();
    });

    await page.getByTestId('replay-file-input').setInputFiles({
      name: 'other.json',
      mimeType: 'application/json',
      buffer: Buffer.from(otherJson, 'utf8'),
    });
    await expect(page.getByTestId('replay-panel')).toBeVisible();
    await page.getByTestId('replay-last').click();

    // 关闭回放
    await page.getByTestId('replay-close').click();
    await expect(page.getByTestId('cell-1-1')).toBeVisible();

    // 当前对局必须原样保留（2 步，不是存档的步数）
    const after = await readState(page);
    expect(after.cells).toEqual(before.cells);
    expect(after.moveCount).toBe(2);
    expect(await actionCount(page)).toBe(2);
  });

  test('坏存档被拒绝，且不进入回放、不破坏当前对局', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await page.getByTestId('cell-1-1').click();
    const before = await readState(page);

    const badCases: Array<[string, string]> = [
      ['非法 JSON', '{bad'],
      ['缺 version', JSON.stringify({ actions: [] })],
      [
        '含非法动作',
        JSON.stringify({
          version: 1,
          rulesVersion: '1.0',
          meta: {},
          actions: [{ type: 'drop', board: 5, cell: 5 }],
        }),
      ],
    ];

    for (const [label, payload] of badCases) {
      await page.getByTestId('replay-file-input').setInputFiles({
        name: 'bad.json',
        mimeType: 'application/json',
        buffer: Buffer.from(payload, 'utf8'),
      });

      // 不应进入回放面板
      await expect(page.getByTestId('replay-panel'), `${label} 不应打开回放`).toHaveCount(0);
      // 提示条报错
      await expect(page.getByTestId('notice')).toContainText('无法回放');

      // 当前对局未变
      const now = await readState(page);
      expect(now.cells, `${label} 之后局面被破坏`).toEqual(before.cells);
      expect(now.moveCount).toBe(before.moveCount);
    }
  });

  test('空存档也能回放（只有开局帧）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const emptySave = JSON.stringify({
      version: 1,
      rulesVersion: '1.0',
      meta: {},
      actions: [],
    });

    await page.getByTestId('replay-file-input').setInputFiles({
      name: 'empty.json',
      mimeType: 'application/json',
      buffer: Buffer.from(emptySave, 'utf8'),
    });

    await expect(page.getByTestId('replay-panel')).toBeVisible();
    await expect(page.getByTestId('replay-step')).toContainText('0 / 0');
    expect(await readReplayCell(page, 1, 1)).toBe('');
  });

  test('回放存档后可以继续回放本局', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const json = await makeSave(page);

    await page.getByTestId('restart').click();
    await page.getByTestId('cell-2-2').click();

    // 先回放存档
    await page.getByTestId('replay-file-input').setInputFiles({
      name: 'g.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json, 'utf8'),
    });
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');
    await page.getByTestId('replay-close').click();

    // 再回放本局（1 步）
    await page.getByTestId('replay-open').click();
    await expect(page.getByTestId('replay-panel')).toContainText('本局回放');
    await expect(page.getByTestId('replay-step')).toContainText('0 / 1');
  });

  test('通过 window API 也能从 JSON 打开回放', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const json = await makeSave(page);
    await page.getByTestId('restart').click();

    const reason = await page.evaluate((payload) => {
      const w = window as unknown as {
        __jiugong: { openReplayFromJson: (s: string) => string | null };
      };
      return w.__jiugong.openReplayFromJson(payload);
    }, json);

    expect(reason).toBeNull();
    await expect(page.getByTestId('replay-panel')).toBeVisible();
    await expect(page.getByTestId('replay-step')).toContainText('0 / 3');
  });

  test('window API 传坏 JSON 返回原因而不是抛错', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const reason = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong: { openReplayFromJson: (s: string) => string | null };
      };
      return w.__jiugong.openReplayFromJson('{bad');
    });
    expect(reason).not.toBeNull();
    expect(reason!.length).toBeGreaterThan(0);
    await expect(page.getByTestId('replay-panel')).toHaveCount(0);
  });

  test('回放存档时棋盘只读', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const json = await makeSave(page);
    await page.getByTestId('restart').click();

    await page.getByTestId('replay-file-input').setInputFiles({
      name: 'g.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json, 'utf8'),
    });

    await expect(page.getByTestId('replay-cell-1-1')).toBeDisabled();

    // 强制点击也不会改变当前对局
    await page.getByTestId('replay-cell-1-1').click({ force: true });
    expect(await actionCount(page)).toBe(0);
  });
});
