import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 九宫 Plus · 浏览器端验收
 *
 * 目标：在**真浏览器**里把完整对局流程点一遍，
 *   - 控制台一报错就算失败
 *   - 每一步截图存进项目（作为交差证据）
 *
 * 测的是**用户感受得到的行为**（点哪、显示什么、能不能走完一局），
 * 不是内部变量名或函数调用次数。
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

/** 收集控制台错误与页面异常 */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`[pageerror] ${err.message}`);
  });
  return errors;
}

/** 读取内核状态（页面暴露了 window.__jiugong） */
async function readState(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as {
      __jiugong: { getState: () => { cells: number[]; owners: number[]; turn: number; forced: number; chooser: number; status: string; winner: number | null; moveCount: number } };
    }).__jiugong.getState();
    return {
      cells: s.cells,
      owners: s.owners,
      turn: s.turn,
      forced: s.forced,
      chooser: s.chooser,
      status: s.status,
      winner: s.winner,
      moveCount: s.moveCount,
    };
  });
}

/** 点一个格子 */
async function clickCell(page: Page, board: number, cell: number): Promise<void> {
  await page.getByTestId(`cell-${board}-${cell}`).click();
}

/**
 * 走一步（确定性策略）。
 *
 * 策略要点：**必须让落子的格位分散**。
 * 若每步都点第一个空格，所有落子的格位都是 1，对手就永远被赶到宫 1，
 * 没人能在同一宫里下第二子，于是永远打不出三连 —— 对局根本走不到死宫。
 * 这里用一个随步数变化的偏移来选格位，保证不同宫里能各下几子。
 *
 * @param step 当前步数（用于选择格位）
 */
async function playOneStep(page: Page, step: number): Promise<boolean> {
  const st = await readState(page);
  if (st.status !== 'playing') return false;

  // 待指定：点第一个可选宫
  if (st.chooser !== 0) {
    const selectable = page.locator('.jg-sub--selectable').first();
    if ((await selectable.count()) === 0) return false;
    await selectable.click();
    return true;
  }

  const boards = st.forced !== 0 ? [st.forced] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (const b of boards) {
    // 格位按步数轮转，让落点分散
    for (let k = 0; k < 9; k++) {
      const c = ((step + k) % 9) + 1;
      const cell = page.getByTestId(`cell-${b}-${c}`);
      if ((await cell.count()) === 0) continue;
      if (await cell.isDisabled()) continue;
      const mark = (await cell.locator('.jg-mark').textContent()) ?? '';
      if (mark !== '') continue; // 已有子
      await cell.click();
      return true;
    }
  }
  return false;
}

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

test.describe('九宫 Plus · 浏览器验收', () => {
  test('完整对局流程：首手 → 路由 → 死宫指定 → 终局', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    // ---- 初始状态 ----
    let state = await readState(page);
    expect(state.status, '开局应为 playing').toBe('playing');
    expect(state.turn, 'A 先手').toBe(1);
    expect(state.moveCount).toBe(0);
    await expect(page.getByTestId('status')).toContainText('A 落子');
    await page.screenshot({ path: join(SHOT_DIR, '01-initial.png'), fullPage: true });

    // ---- 首手禁中心格 ----
    // 点 5 号宫的 5 号格，必须无效
    await clickCell(page, 5, 5);
    state = await readState(page);
    expect(state.moveCount, '首手落中心格应被拒绝').toBe(0);
    expect(state.cells[40], '5-5 格必须仍为空').toBe(0);
    await page.screenshot({ path: join(SHOT_DIR, '02-first-move-ban-center.png'), fullPage: true });

    // ---- 首手：落在宫 5 的格 1 ----
    await clickCell(page, 5, 1);
    state = await readState(page);
    expect(state.moveCount, '首手应成功').toBe(1);
    // 扁平索引 = (board - 1) * 9 + (cell - 1)；5-1 → 36
    expect(state.cells[36], '5-1 应有子').toBe(1);
    expect(state.cells[40], '5-5 应仍为空').toBe(0);
    // 路由：格位 1 → 必须进宫 1
    expect(state.forced, '落格 1 后应强制进宫 1').toBe(1);
    expect(state.turn, '轮到 B').toBe(2);
    await expect(page.getByTestId('status')).toContainText('B 落子');
    await expect(page.getByTestId('status')).toContainText('必须进入宫 1');
    await page.screenshot({ path: join(SHOT_DIR, '03-first-move-routed.png'), fullPage: true });

    /*
     * ---- 强制约束：B 不能落到别的宫 ----
     *
     * ⚠️ 语义从「点了被拒」改成「根本点不动」。
     *
     * 以前 UI 只按「宫是否被占领」决定 disabled，
     * 强制态的其它 8 宫照样能点 —— 点下去被服务器拒，玩家看到的是
     * 「点了没反应」。现在正确禁用了，测试要断言**禁用**而不是「点了被拒」。
     */
    await expect(page.getByTestId('cell-3-3'), '越宫落子应被禁用').toBeDisabled();
    state = await readState(page);
    expect(state.moveCount, '步数不该变').toBe(1);
    expect(state.cells[2 * 9 + 2], '3-3 应仍为空').toBe(0);

    // 强制宫内应当是**可点**的
    await expect(page.getByTestId('cell-1-3'), '强制宫内的空格应可点').toBeEnabled();

    // ---- B 合法落子：宫 1 的格 3 ----
    await clickCell(page, 1, 3);
    state = await readState(page);
    expect(state.moveCount).toBe(2);
    expect(state.cells[2], '1-3 应是 B 的子').toBe(2);
    // 路由：格位 3 → 必须进宫 3
    expect(state.forced, '落格 3 后应强制进宫 3').toBe(3);
    await page.screenshot({ path: join(SHOT_DIR, '04-second-move.png'), fullPage: true });

    // ---- 终局：通过连续合法落子跑完一局 ----
    let guard = 0;
    let sawDeadBoard = false;
    let sawDesignation = false;
    while (guard++ < 400) {
      const st = await readState(page);
      if (st.status !== 'playing') break;
      if (st.owners.some((o) => o === 1 || o === 2)) sawDeadBoard = true;
      if (st.chooser !== 0) sawDesignation = true;
      if (!(await playOneStep(page, guard))) break;
    }

    state = await readState(page);
    expect(state.status, '对局应走到终局').not.toBe('playing');
    expect(state.status, '不能是异常状态').toMatch(/won|count-won|draw/);
    expect(sawDeadBoard, '对局中应出现被占领的宫').toBe(true);
    expect(sawDesignation, '应触发过死宫重定向（指定权）').toBe(true);
    await page.screenshot({ path: join(SHOT_DIR, '05-game-over.png'), fullPage: true });

    // ---- 走子记录有内容 ----
    const logCount = await page.getByTestId('log').locator('li').count();
    expect(logCount, '走子记录应有条目').toBeGreaterThan(0);

    // ---- 控制台零错误 ----
    expect(errors, `控制台有报错：\n${errors.join('\n')}`).toEqual([]);
  });

  test('死宫重定向：占领者获得指定权，界面能选宫', async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto('/');
    await enterLocalGame(page);
    let sawDeadBoard = false;
    let sawDesignation = false;
    let designationShotTaken = false;

    for (let step = 0; step < 400; step++) {
      const st = await readState(page);
      if (st.status !== 'playing') break;
      if (st.owners.some((o) => o === 1 || o === 2)) sawDeadBoard = true;

      if (st.chooser !== 0) {
        sawDesignation = true;
        if (!designationShotTaken) {
          await page.screenshot({ path: join(SHOT_DIR, '06-designation-required.png'), fullPage: true });
          designationShotTaken = true;
        }
        await expect(page.getByTestId('status')).toContainText('指定落点宫');
        // 指定态下，可选宫应有高亮且只有活宫可选
        const selectableCount = await page.locator('.jg-sub--selectable').count();
        expect(selectableCount, '指定态应高亮可选的活宫').toBeGreaterThan(0);
        await page.locator('.jg-sub--selectable').first().click();
        continue;
      }

      if (!(await playOneStep(page, step))) break;
    }

    expect(sawDeadBoard, '对局中应出现被占领的宫').toBe(true);
    expect(sawDesignation, '应触发过死宫重定向（指定权）').toBe(true);
    expect(designationShotTaken, '应截到指定态的界面').toBe(true);

    const errorsText = errors.join('\n');
    expect(errorsText, `控制台有报错：\n${errorsText}`).toBe('');
  });
});
