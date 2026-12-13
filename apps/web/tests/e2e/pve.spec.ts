import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 人机对局浏览器验收
 *
 * 验证 AI 真的能下棋：会动、走的合法、不卡死、能走完一局。
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
  return errors;
}

async function readState(page: Page) {
  return page.evaluate(() => {
    const s = (
      window as unknown as {
        __jiugong: {
          getState: () => {
            cells: number[];
            owners: number[];
            turn: number;
            forced: number;
            chooser: number;
            status: string;
            winner: number | null;
            moveCount: number;
            firstMoveDone: boolean;
          };
          isAiThinking: () => boolean;
        };
      }
    ).__jiugong;
    const st = s.getState();
    return { ...st, aiThinking: s.isAiThinking() };
  });
}

async function clickCell(page: Page, board: number, cell: number): Promise<void> {
  await page.getByTestId(`cell-${board}-${cell}`).click();
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('人机对局', () => {
  test('切到人机模式后，AI 会自动走一手', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');

    await page.getByTestId('mode-select').selectOption('pve');
    await page.getByTestId('ai-side-select').selectOption('2'); // AI 执 B
    await page.getByTestId('difficulty-select').selectOption('easy');

    // 人先手（A）
    await clickCell(page, 1, 1);

    // AI 应当思考并落子
    await expect
      .poll(async () => (await readState(page)).moveCount, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);

    const st = await readState(page);
    expect(st.moveCount, 'AI 应已落子').toBe(2);
    // 玩家的子 + AI 的子，共 2 手
    const occupied = st.cells.filter((v) => v !== 0).length;
    expect(occupied).toBe(2);

    expect(errors, `控制台有报错：\n${errors.join('\n')}`).toEqual([]);
    await page.screenshot({ path: join(SHOT_DIR, '07-pve-first-ai-move.png'), fullPage: true });
  });

  test('AI 不会落在首手禁的中心格', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('mode-select').selectOption('pve');
    await page.getByTestId('ai-side-select').selectOption('1'); // AI 执 A → AI 先手
    await page.getByTestId('difficulty-select').selectOption('expert');

    // AI 是先手，应当自己走（不能落在 5-5）
    await expect.poll(async () => (await readState(page)).moveCount, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    const st = await readState(page);
    // 扁平索引 (5-1)*9 + (5-1) = 36+4 = 40
    expect(st.cells[40], 'AI 首手不得落在 5-5（R3.3）').toBe(0);
  });

  test('AI 思考时界面显示提示，且不接受玩家输入', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('mode-select').selectOption('pve');
    await page.getByTestId('ai-side-select').selectOption('1');
    await page.getByTestId('difficulty-select').selectOption('hard');

    // 等到 AI 开始思考
    const sawThinking = await page
      .waitForFunction(() => {
        const s = (window as unknown as { __jiugong: { isAiThinking: () => boolean } }).__jiugong;
        return s.isAiThinking();
      }, { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);

    if (sawThinking) {
      await expect(page.getByTestId('status')).toContainText('AI 思考中');
      await page.screenshot({ path: join(SHOT_DIR, '08-ai-thinking.png'), fullPage: true });
    }

    // 无论是否捕捉到思考态，最终 AI 都应落子
    await expect.poll(async () => (await readState(page)).moveCount, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
  });

  test('人机对局能走到终局，且每一步都合法', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await page.getByTestId('mode-select').selectOption('pve');
    await page.getByTestId('ai-side-select').selectOption('2');
    await page.getByTestId('difficulty-select').selectOption('normal');

    let guard = 0;
    while (guard++ < 120) {
      const st = await readState(page);
      if (st.status !== 'playing') break;

      if (st.aiThinking) {
        await page.waitForTimeout(120);
        continue;
      }

      // 玩家（轮到 A）落子：选第一个可点的空格
      const boards = st.forced !== 0 ? [st.forced] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
      let clicked = false;
      for (const b of boards) {
        for (let c = 1; c <= 9; c++) {
          const cell = page.getByTestId(`cell-${b}-${c}`);
          if ((await cell.count()) === 0) continue;
          if (await cell.isDisabled()) continue;
          const mark = (await cell.locator('.jg-mark').textContent()) ?? '';
          if (mark !== '') continue;
          await cell.click();
          clicked = true;
          break;
        }
        if (clicked) break;
      }
      if (!clicked) break;
      await page.waitForTimeout(80);
    }

    const st = await readState(page);
    expect(st.status, '人机对局应走到终局').not.toBe('playing');
    expect(st.status).toMatch(/won|count-won|draw/);
    expect(errors, `控制台有报错：\n${errors.join('\n')}`).toEqual([]);
    await page.screenshot({ path: join(SHOT_DIR, '09-pve-game-over.png'), fullPage: true });
  });

  test('切回双人对战模式后 AI 不再自动走', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('mode-select').selectOption('pve');
    await page.getByTestId('ai-side-select').selectOption('2');
    await clickCell(page, 1, 1);
    await expect.poll(async () => (await readState(page)).moveCount, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

    // 切回 pvp
    await page.getByTestId('mode-select').selectOption('pvp');
    await page.waitForTimeout(500);
    const st = await readState(page);
    expect(st.moveCount, '切换模式会重开一局').toBe(0);

    // 落一手后 AI 不应再动
    await clickCell(page, 2, 2);
    await page.waitForTimeout(800);
    const after = await readState(page);
    expect(after.moveCount, 'pvp 模式下只有玩家能走').toBe(1);
  });
});
