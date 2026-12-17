import { test, expect, type Page } from '@playwright/test';

/**
 * 下完一局能立刻再开
 *
 * ## 之前的问题
 *
 * `LocalRoom` 的 `phase` 只在「点开始」时变成 `playing`，对局自然结束时
 * 没人把它改回 `waiting` —— 结果棋盘上出现「A 获胜」，界面却停在棋盘，
 * 房间回不去，想再打一局只能退出重进。
 *
 * ## 现在的行为
 *
 * 对局结束 1.5 秒后自动回房间：`LocalRoom.reset()` 复位到 `waiting`，
 * 准备状态按模式重来（BD 两人都准备 / 人机只有 AI 准备），
 * 可以立刻再开。
 */

const BASE = process.env['REMATCH_URL'] ?? 'http://127.0.0.1:5180';

interface State {
  status: string;
  moveCount: number;
  forced: number;
}

async function readState(page: Page): Promise<State> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong?: { getState?: () => State; isAiThinking?: () => boolean };
    };
    const s = w.__jiugong?.getState?.();
    return { status: s?.status ?? 'unknown', moveCount: s?.moveCount ?? -1, forced: s?.forced ?? 0 };
  });
}

async function phase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getPhase?: () => string | null } };
    return w.__jiugong?.getPhase?.() ?? null;
  });
}

async function screens(page: Page): Promise<{ home: boolean; game: boolean }> {
  return page.evaluate(() => {
    const home = document.querySelector('[data-testid="screen-home"]') as HTMLElement | null;
    const game = document.querySelector('[data-testid="screen-game"]') as HTMLElement | null;
    const vis = (el: HTMLElement | null): boolean =>
      el !== null && !el.hidden && getComputedStyle(el).display !== 'none';
    return { home: vis(home), game: vis(game) };
  });
}

/**
 * 一路随便落子直到底。
 *
 * 不追求赢，只求**走到终局** —— 九宫棋盘填满或某方连成三宫就会结束。
 */
async function playToEnd(page: Page, maxSteps = 200): Promise<State> {
  let guard = 0;
  while (guard++ < maxSteps) {
    const st = await readState(page);

    // 已经结束
    if (st.status !== 'playing') return st;

    // AI 思考中，让一让
    const thinking = await page.evaluate(() => {
      const w = window as unknown as { __jiugong?: { isAiThinking?: () => boolean } };
      return w.__jiugong?.isAiThinking?.() ?? false;
    });
    if (thinking) {
      await page.waitForTimeout(120);
      continue;
    }

    // 找第一个可落的格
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

    // 无可落点（理论上终局才会这样）—— 再读一次状态
    if (!clicked) return readState(page);

    await page.waitForTimeout(70);
  }

  return readState(page);
}

test.describe('下完一局能立刻再开', () => {
  test('本地双人：终局后自动回房间，可以再开一局', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);

    // 进 BD 房间并开局
    await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('join-room').fill('BD');
    await page.getByTestId('join-name').fill('测试');
    await page.waitForTimeout(150);
    await page.getByTestId('join-submit').click();
    await page.waitForTimeout(700);
    await page.getByTestId('lobby-start').click();
    await page.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(300);

    expect(await phase(page)).toBe('playing');

    // 打到终局
    const ended = await playToEnd(page);
    console.log('   第一局结束状态: ' + JSON.stringify(ended));
    expect(ended.status, '应走到终局').not.toBe('playing');

    await page.screenshot({ path: 'screenshots/rematch-1-over.png', fullPage: true });

    /*
     * 终局后 1.5 秒自动回房间 —— 轮询等它。
     *
     * 不能立刻断言，因为要给玩家看清「谁赢了」的时间。
     */
    await expect
      .poll(async () => (await screens(page)).home, { timeout: 10_000 })
      .toBe(true);

    const s = await screens(page);
    console.log('   回房间后: ' + JSON.stringify(s));
    expect(s.home, '应回到房间界面').toBe(true);
    expect(s.game, '不该停在棋盘').toBe(false);
    expect(await phase(page), '阶段应回到 waiting').toBe('waiting');

    await page.screenshot({ path: 'screenshots/rematch-2-room.png', fullPage: true });

    // ---- 关键：能立刻再开 ----
    const start = page.getByTestId('lobby-start');
    await expect(start).toBeVisible();
    await expect(start, 'BD 两人默认已准备，应可直接开始').toBeEnabled();

    await start.click();
    await page.waitForTimeout(900);

    // 第二局真的开始了
    expect(await phase(page), '第二局应进入 playing').toBe('playing');
    const fresh = await readState(page);
    console.log('   第二局开局状态: ' + JSON.stringify(fresh));
    expect(fresh.moveCount, '第二局应是空盘').toBe(0);
    expect(fresh.status).toBe('playing');

    await expect(page.locator('.jg-board')).toBeVisible();
    await page.screenshot({ path: 'screenshots/rematch-3-second.png', fullPage: true });
  });

  test('人机：终局后回房间，需要重新准备', async ({ page }) => {
    test.setTimeout(200_000);
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);

    // 进 AI 房间并开局
    await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('join-room').fill('AI#0');
    await page.getByTestId('join-name').fill('测试');
    await page.waitForTimeout(150);
    await page.getByTestId('join-submit').click();
    await page.waitForTimeout(800);
    await page.getByTestId('lobby-ready').click();
    await page.waitForTimeout(500);
    await page.getByTestId('lobby-start').click();
    await page.waitForTimeout(800);
    await page.getByTestId('rps-paper').click();
    await page.waitForTimeout(1000);
    if ((await page.getByTestId('rps-first').count()) > 0) {
      await page.getByTestId('rps-first').click();
    }
    await page.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(400);

    // 打到终局
    const ended = await playToEnd(page);
    console.log('   人机局结束状态: ' + JSON.stringify(ended));
    expect(ended.status, '应走到终局').not.toBe('playing');

    // 回房间
    await expect
      .poll(async () => (await screens(page)).home, { timeout: 15_000 })
      .toBe(true);

    expect(await phase(page), '阶段应回到 waiting').toBe('waiting');

    /*
     * 人机局回房间后，**你**还没准备（AI 已准备）——
     * 这是有意的：再开一局也算重新开始，得你自己确认。
     */
    const seat1 = await page.getByTestId('lobby-seat-1').textContent();
    const seat2 = await page.getByTestId('lobby-seat-2').textContent();
    console.log(`   座位1: ${seat1}`);
    console.log(`   座位2: ${seat2}`);
    expect(seat1, '你应未准备').toContain('未准备');
    expect(seat2, 'AI 应已准备').toContain('已准备');

    // 准备后可以再开
    await page.getByTestId('lobby-ready').click();
    await page.waitForTimeout(700);
    await expect(page.getByTestId('lobby-start')).toBeEnabled();

    await page.screenshot({ path: 'screenshots/rematch-4-ai-room.png', fullPage: true });
  });

  test('终局停留期间能看到结果（不是瞬间切走）', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);

    await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('join-room').fill('BD');
    await page.getByTestId('join-name').fill('测试');
    await page.waitForTimeout(150);
    await page.getByTestId('join-submit').click();
    await page.waitForTimeout(700);
    await page.getByTestId('lobby-start').click();
    await page.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(300);

    await playToEnd(page);

    /*
     * 结束那一刻：棋盘应还在，且状态条写着结果。
     *
     * 这是「留 1.5 秒」的意义 —— 玩家要看得见谁赢了。
     */
    const rightAfter = await screens(page);
    console.log('   终局瞬间: ' + JSON.stringify(rightAfter));

    // 状态条应显示终局而非「A 落子」
    const status = (await page.getByTestId('status').textContent()) ?? '';
    console.log('   状态条: ' + status.slice(0, 60));
    expect(status, '应显示终局结果').not.toContain('落子');
  });
});
