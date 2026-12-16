import { test, expect, type Page } from '@playwright/test';

/**
 * 三界面验收（参考 YGOMobile）
 *
 * 要证明的是：**房间界面和游戏界面是两个独立页面**，同一时刻只显示一个。
 *
 *   界面 1  加入房间表单    screen-home 可见 / screen-game 隐藏
 *   界面 2  房间内座位列表  screen-home 可见 / screen-game 隐藏
 *   界面 3  棋盘            screen-home 隐藏 / screen-game 可见
 */

const BASE = process.env['SCREEN_URL'] ?? 'http://127.0.0.1:5180';
const WS = 'ws://127.0.0.1:5181';

/** 读当前显示的界面 */
async function whichScreen(page: Page): Promise<{ home: boolean; game: boolean }> {
  return page.evaluate(() => {
    const home = document.querySelector('[data-testid="screen-home"]') as HTMLElement | null;
    const game = document.querySelector('[data-testid="screen-game"]') as HTMLElement | null;
    const visible = (el: HTMLElement | null): boolean =>
      el !== null && !el.hidden && getComputedStyle(el).display !== 'none';
    return { home: visible(home), game: visible(game) };
  });
}

/** 在加入表单里填信息并提交 */
async function joinViaForm(
  page: Page,
  room: string,
  name: string,
  spectate = false,
): Promise<void> {
  await page.getByTestId('join-server').fill(WS);
  await page.getByTestId('join-room').fill(room);
  await page.getByTestId('join-name').fill(name);
  if (spectate) await page.getByTestId('join-spectate').check();
  await page.getByTestId('join-submit').click();
}

test.describe('三界面分离', () => {
  test('界面 1：初始就是「加入房间」表单，没有棋盘', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(700);

    // 初始是双人模式 → 游戏界面。先切到联机，才会进房间界面
    await page.getByTestId('mode-select').selectOption('online');
    await page.waitForTimeout(700);

    const scr = await whichScreen(page);
    console.log('   切联机后: ' + JSON.stringify(scr));
    expect(scr.home, '应显示房间界面').toBe(true);
    expect(scr.game, '不该显示游戏界面').toBe(false);

    // 加入表单可见
    await expect(page.getByTestId('join-submit')).toBeVisible();
    await expect(page.getByTestId('join-room')).toBeVisible();

    // 棋盘不可见（在隐藏的 game 界面里）
    await expect(page.locator('.jg-board')).toBeHidden();

    await page.screenshot({ path: 'screenshots/screen-1-join.png', fullPage: true });
  });

  test('界面 2 → 3：房间内到棋盘', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(500);
      await p!.getByTestId('mode-select').selectOption('online');
      await p!.waitForTimeout(500);
    }

    const room = 'scr-' + Date.now().toString().slice(-5);

    // ---- 两人通过表单进房 ----
    await joinViaForm(p1!, room, '甲');
    await joinViaForm(p2!, room, '乙');
    await p1!.waitForTimeout(1500);

    // 界面 2：房间内
    const s2 = await whichScreen(p1!);
    console.log('   进房后: ' + JSON.stringify(s2));
    expect(s2.home, '房间内仍是房间界面').toBe(true);
    expect(s2.game, '还没开始，不该有棋盘').toBe(false);

    await expect(p1!.getByTestId('lobby')).toBeVisible();
    await expect(p1!.getByTestId('lobby-ready')).toBeVisible();
    await expect(p1!.locator('.jg-board')).toBeHidden();

    await p1!.screenshot({ path: 'screenshots/screen-2-room.png', fullPage: true });

    // ---- 准备 → 开始 → 猜拳 ----
    await p1!.getByTestId('lobby-ready').click();
    await p2!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(1000);
    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1000);

    // 猜拳阶段仍在房间界面
    const s3 = await whichScreen(p1!);
    console.log('   猜拳阶段: ' + JSON.stringify(s3));
    expect(s3.home, '猜拳也在房间界面').toBe(true);
    expect(s3.game).toBe(false);

    await p1!.screenshot({ path: 'screenshots/screen-3-rps.png', fullPage: true });

    await p1!.getByTestId('rps-rock').click();
    await p2!.getByTestId('rps-scissors').click();
    await p1!.waitForTimeout(1200);
    await p1!.getByTestId('rps-first').click();
    await p1!.waitForTimeout(1200);

    // ---- 界面 3：棋盘 ----
    const s4 = await whichScreen(p1!);
    console.log('   开始对局: ' + JSON.stringify(s4));
    expect(s4.home, '对局中房间界面隐藏').toBe(false);
    expect(s4.game, '对局中显示游戏界面').toBe(true);

    await expect(p1!.getByTestId('lobby')).toBeHidden();
    await expect(p1!.locator('.jg-board')).toBeVisible();

    await p1!.screenshot({ path: 'screenshots/screen-4-game.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('离开房间回到界面 1', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);
    await page.getByTestId('mode-select').selectOption('online');
    await page.waitForTimeout(500);

    const room = 'lv-' + Date.now().toString().slice(-5);
    await joinViaForm(page, room, '甲');
    await page.waitForTimeout(1500);

    await expect(page.getByTestId('lobby-ready')).toBeVisible();

    // 点「离开」
    await page.getByTestId('lobby-leave').click();
    await page.waitForTimeout(1200);

    const s = await whichScreen(page);
    console.log('   离开后: ' + JSON.stringify(s));
    expect(s.home, '仍在房间界面（显示加入表单）').toBe(true);
    expect(s.game).toBe(false);

    // 表单回来了
    await expect(page.getByTestId('join-submit')).toBeVisible();

    await ctx.close();
  });
});
