import { test, expect, type Page } from '@playwright/test';

/**
 * 人机局猜拳：**AI 赢了必须能自动选边**，不能卡住
 *
 * ## 为什么要单独测
 *
 * 联机时猜拳赢家是真人，他点「我先手/我后手」。
 * 本地人机局里若 AI 赢了（`winner === 2`），原本的界面会显示
 * 「等对方选先后手…」—— 但本地没有「对方」会去点按钮，**游戏永远卡住**。
 *
 * 修法是 AI 赢了自动选（main.ts 的 onRps 里做）。
 */

const BASE = process.env['AIWIN_URL'] ?? 'http://127.0.0.1:5180';

/** 进 AI 房间、准备、开始 */
async function toRps(page: Page, room = 'AI#0'): Promise<void> {
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByTestId('join-room').fill(room);
  await page.getByTestId('join-name').fill('测试');
  await page.waitForTimeout(200);
  await page.getByTestId('join-submit').click();
  await page.waitForTimeout(1000);

  await page.getByTestId('lobby-ready').click();
  await page.waitForTimeout(600);
  await page.getByTestId('lobby-start').click();
  await page.waitForTimeout(900);
}

async function phase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getPhase?: () => string | null } };
    return w.__jiugong?.getPhase?.() ?? null;
  });
}

async function stage(page: Page): Promise<{ rps?: { winner: number | null; draw: boolean } } | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getStage?: () => unknown } };
    return (w.__jiugong?.getStage?.() ?? null) as { rps?: { winner: number | null; draw: boolean } } | null;
  });
}

test.describe('人机猜拳 · AI 赢时自动选边', () => {
  test('AI 赢了不会卡在「等对方选」', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);

    await toRps(page, 'AI#0');
    expect(await phase(page)).toBe('rps');

    /*
     * AI 的出拳序列是 rock → paper → scissors 轮换（main.ts 的 pickAiHand）。
     * 第一轮 AI 出 rock。
     *
     * 你要**故意输**：出 scissors（剪刀输给石头）。
     * 这样 winner = 2（AI 赢）→ 触发自动选边。
     */
    await page.getByTestId('rps-scissors').click();
    await page.waitForTimeout(800);

    const st = await stage(page);
    console.log('   出剪刀后的 rps: ' + JSON.stringify(st?.rps));
    expect(st?.rps?.winner, 'AI 应赢这一轮').toBe(2);

    // 关键：AI 赢了之后不会卡住 —— 应该很快进 playing
    await expect
      .poll(async () => phase(page), { timeout: 15_000 })
      .toBe('playing');

    console.log('   AI 赢后阶段: ' + (await phase(page)));
    await page.screenshot({ path: 'screenshots/rc-7-ai-wins.png', fullPage: true });
  });

  test('AI 赢了之后棋盘可用（不是空转）', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);
    await toRps(page, 'AI#0');

    await page.getByTestId('rps-scissors').click();

    await expect.poll(async () => phase(page), { timeout: 15_000 }).toBe('playing');

    // 棋盘可见
    await expect(page.locator('.jg-board')).toBeVisible();

    /*
     * AI 落子走的是 30ms 的 setTimeout（让出主线程），
     * 刚进 playing 那一刻 moveCount 还是 0 —— 必须**轮询**等它。
     */
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __jiugong?: { getState?: () => { moveCount: number; status: string } };
            };
            return w.__jiugong?.getState?.()?.moveCount ?? -1;
          }),
        { timeout: 15_000 },
      )
      .toBeGreaterThanOrEqual(1);

    const state = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong?: { getState?: () => { moveCount: number; turn: number; status: string } };
      };
      return w.__jiugong?.getState?.() ?? null;
    });
    console.log('   AI 落子后: ' + JSON.stringify(state));
    expect(state?.status, '应处于对局中').toBe('playing');
  });

  test('你赢了时仍能看到选边按钮', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);
    await toRps(page, 'AI#0');

    // AI 第一轮出 rock；你出 paper（布包石头）→ 你赢
    await page.getByTestId('rps-paper').click();
    await page.waitForTimeout(900);

    const st = await stage(page);
    console.log('   出布后的 rps: ' + JSON.stringify(st?.rps));
    expect(st?.rps?.winner, '你应赢这一轮').toBe(1);

    // 你赢了 → 有选边按钮
    await expect(page.getByTestId('rps-first')).toBeVisible();
    await expect(page.getByTestId('rps-second')).toBeVisible();

    // 选先手 → 进对局
    await page.getByTestId('rps-first').click();
    await page.waitForTimeout(1200);
    expect(await phase(page)).toBe('playing');

    await page.screenshot({ path: 'screenshots/rc-8-you-win.png', fullPage: true });
  });
});
