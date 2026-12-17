import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame, enterAiGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 对局存档浏览器验收
 *
 * 验证的是**用户数据安全**，不是"能导出"：
 *   1. 导出 → 重置 → 导入，局面完全还原
 *   2. 坏存档被拒绝，且原有局面不被破坏
 *   3. 导出的 JSON 能被内核复算（不是只结构正确）
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

interface StateSnapshot {
  cells: number[];
  owners: number[];
  turn: number;
  status: string;
  moveCount: number;
  forced: number;
  chooser: number;
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  return errors;
}

async function readState(page: Page): Promise<StateSnapshot> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong: { getState: () => StateSnapshot };
    };
    return w.__jiugong.getState();
  });
}

async function readActionCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { getActionCount: () => number } };
    return w.__jiugong.getActionCount();
  });
}

async function exportGame(page: Page): Promise<string> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong: { exportGame: () => string } };
    return w.__jiugong.exportGame();
  });
}

async function importGame(page: Page, json: string): Promise<string | null> {
  return page.evaluate((payload) => {
    const w = window as unknown as {
      __jiugong: { importGame: (s: string) => string | null };
    };
    return w.__jiugong.importGame(payload);
  }, json);
}

/** 走几步真实对局（pvp 模式，玩家手动点） */
async function playMoves(page: Page): Promise<void> {
  await page.getByTestId('cell-1-1').click();
  await page.getByTestId('cell-1-2').click();
  await page.getByTestId('cell-2-1').click();
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('对局存档', () => {
  test('导出 → 重置 → 导入，局面完全还原', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);
    const before = await readState(page);
    const countBefore = await readActionCount(page);
    expect(countBefore).toBe(3);

    const json = await exportGame(page);
    expect(json.length).toBeGreaterThan(0);
    // 必须是纯 JSON
    expect(() => JSON.parse(json)).not.toThrow();

    // 重置后局面应清空
    await page.getByTestId('restart').click();
    const cleared = await readState(page);
    expect(cleared.moveCount).toBe(0);

    // 导入后应还原
    const reason = await importGame(page, json);
    expect(reason, `导入失败：${reason}`).toBeNull();

    const after = await readState(page);
    expect(after.cells).toEqual(before.cells);
    expect(after.owners).toEqual(before.owners);
    expect(after.turn).toBe(before.turn);
    expect(after.status).toBe(before.status);
    expect(after.moveCount).toBe(before.moveCount);
    expect(after.forced).toBe(before.forced);
    expect(after.chooser).toBe(before.chooser);

    expect(await readActionCount(page)).toBe(countBefore);
    expect(errors.join('\n')).toBe('');

    // 回归：盘上已有子时不能显示「还没有落子」的空态提示
    // （导入走 render(state, [])，events 为空，曾误显示空态）
    await expect(page.getByTestId('log-empty')).toHaveCount(0);

    await page.screenshot({ path: join(SHOT_DIR, '12-save-imported.png'), fullPage: true });
  });

  test('导出的 JSON 带格式版本与规则版本', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);

    const raw = await exportGame(page);
    const save = JSON.parse(raw) as {
      version?: number;
      rulesVersion?: string;
      actions?: unknown[];
      meta?: Record<string, unknown>;
    };

    expect(typeof save.version).toBe('number');
    expect(typeof save.rulesVersion).toBe('string');
    expect(Array.isArray(save.actions)).toBe(true);
    expect(save.actions?.length).toBe(3);
    expect(save.meta).toBeTruthy();
    // 存档只存动作，不存局面（状态由内核复算）
    expect(save).not.toHaveProperty('final');
    expect(save).not.toHaveProperty('initial');
  });

  test('空对局也能导出导入', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const json = await exportGame(page);
    const save = JSON.parse(json) as { actions: unknown[] };
    expect(save.actions.length).toBe(0);

    const reason = await importGame(page, json);
    expect(reason).toBeNull();
    const st = await readState(page);
    expect(st.moveCount).toBe(0);
  });

  test('坏存档被拒绝，且不破坏当前局面', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);
    const before = await readState(page);

    const badCases: Array<[string, string]> = [
      ['非法 JSON', '{not json'],
      ['缺 version', JSON.stringify({ actions: [] })],
      ['版本过高', JSON.stringify({ version: 999, actions: [] })],
      ['缺 actions', JSON.stringify({ version: 1 })],
      [
        '含非法动作（首手落中心格）',
        JSON.stringify({
          version: 1,
          rulesVersion: '1.0',
          meta: {},
          actions: [{ type: 'drop', board: 5, cell: 5 }],
        }),
      ],
      [
        '动作越界',
        JSON.stringify({
          version: 1,
          rulesVersion: '1.0',
          meta: {},
          actions: [{ type: 'drop', board: 99, cell: 99 }],
        }),
      ],
    ];

    for (const [label, payload] of badCases) {
      const reason = await importGame(page, payload);
      expect(reason, `${label} 应被拒绝`).not.toBeNull();
      expect(reason!.length, `${label} 的拒绝原因不能为空`).toBeGreaterThan(0);

      // 关键：原局面不能被破坏
      const now = await readState(page);
      expect(now.cells, `${label} 之后局面被破坏了`).toEqual(before.cells);
      expect(now.moveCount).toBe(before.moveCount);
    }
  });

  test('导入后可以继续下棋，且历史能继续累积', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);
    const json = await exportGame(page);

    await page.getByTestId('restart').click();
    await importGame(page, json);
    expect(await readActionCount(page)).toBe(3);

    // 继续走一步。
    // 注意：第 3 步落在宫 2 格 1 → 强制进宫 1（R3.1），
    // 所以这里必须点宫 1 内的格子，点宫 2 会被内核拒绝。
    await page.getByTestId('cell-1-3').click();
    expect(await readActionCount(page)).toBe(4);

    // 再导出应包含 4 步
    const raw = await exportGame(page);
    const save = JSON.parse(raw) as { actions: unknown[] };
    expect(save.actions.length).toBe(4);
  });

  test('导出按钮会触发下载', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);

    const downloadPromise = page.waitForEvent('download', { timeout: 10_000 });
    await page.getByTestId('export-game').click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/^jiugong-.*\.json$/);

    // 提示条出现
    await expect(page.getByTestId('notice')).toContainText('已导出');
  });

  test('导入失败时提示条显示错误，且左右局面不变', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);
    const before = await readState(page);

    // 走**真实 UI 路径**（文件输入框）才能验证提示条；
    // 直接调 importGame() 只覆盖逻辑，不触发界面反馈。
    await page.getByTestId('import-file').setInputFiles({
      name: 'broken.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{bad', 'utf8'),
    });

    const notice = page.getByTestId('notice');
    await expect(notice).toContainText('导入失败');
    await expect(notice).toHaveAttribute('data-error', 'true');

    const after = await readState(page);
    expect(after.cells).toEqual(before.cells);
  });

  test('通过文件输入框导入合法存档也能成功', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await playMoves(page);
    const json = await exportGame(page);
    const before = await readState(page);

    await page.getByTestId('restart').click();
    expect((await readState(page)).moveCount).toBe(0);

    await page.getByTestId('import-file').setInputFiles({
      name: 'game.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json, 'utf8'),
    });

    await expect(page.getByTestId('notice')).toContainText('导入成功');
    const after = await readState(page);
    expect(after.cells).toEqual(before.cells);
  });

  test('人机模式下的对局也能导出导入', async ({ page }) => {
    // 人机 = AI 房间（房间号驱动）。用 enterAiGame 一步到位。
    await page.goto('/');
    await enterAiGame(page, 'AI#0', true);

    // 玩家先走一手，AI 会自动应手
    await page.getByTestId('cell-1-1').click();
    await expect
      .poll(async () => readActionCount(page), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);

    const json = await exportGame(page);
    const save = JSON.parse(json) as { actions: unknown[]; meta: { playerB?: string } };
    expect(save.actions.length).toBeGreaterThanOrEqual(2);
    expect(save.meta.playerB).toContain('AI');

    // 导入回放
    await page.getByTestId('restart').click();
    const reason = await importGame(page, json);
    expect(reason).toBeNull();
  });
});
