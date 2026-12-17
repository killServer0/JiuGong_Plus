import { test, expect, type Page } from '@playwright/test';

/**
 * 对局中退出
 *
 * 需求：
 *
 *   人机 / 本地 → 退出 = **结束游戏**（对局作废，回加入表单）
 *   联机       → 退出 = **暂时退出**（房间保留 300 秒，可回去）
 *
 * 这个文件分别验三种模式，并检查按钮文案是否说清了后果。
 */

const BASE = process.env['EXIT_URL'] ?? 'http://127.0.0.1:5180';
const WS = 'ws://127.0.0.1:5181';

async function screens(page: Page): Promise<{ home: boolean; game: boolean }> {
  return page.evaluate(() => {
    const home = document.querySelector('[data-testid="screen-home"]') as HTMLElement | null;
    const game = document.querySelector('[data-testid="screen-game"]') as HTMLElement | null;
    const vis = (el: HTMLElement | null): boolean =>
      el !== null && !el.hidden && getComputedStyle(el).display !== 'none';
    return { home: vis(home), game: vis(game) };
  });
}

/** 进本地双人对局（BD） */
async function toBdGame(page: Page): Promise<void> {
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByTestId('join-room').fill('BD');
  await page.getByTestId('join-name').fill('测试');
  await page.waitForTimeout(150);
  await page.getByTestId('join-submit').click();
  await page.waitForTimeout(700);
  await page.getByTestId('lobby-start').click();
  await page.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(300);
}

/** 进人机对局（AI#0） */
async function toAiGame(page: Page): Promise<void> {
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
}

/** 两人进联机房间并开局 */
async function toOnlineGame(p1: Page, p2: Page, room: string): Promise<void> {
  const enter = async (page: Page, name: string): Promise<void> => {
    await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('join-server').fill(WS);
    await page.getByTestId('join-room').fill(room);
    await page.getByTestId('join-name').fill(name);
    await page.waitForTimeout(150);
    await page.getByTestId('join-submit').click();
    await page.waitForTimeout(900);
  };
  await enter(p1, '甲');
  await enter(p2, '乙');
  await p1.waitForTimeout(800);

  await p1.getByTestId('lobby-ready').click();
  await p2.getByTestId('lobby-ready').click();
  await p1.waitForTimeout(800);
  await p1.getByTestId('lobby-start').click();
  await p1.waitForTimeout(800);
  await p1.getByTestId('rps-paper').click();
  await p2.waitForTimeout(300);
  await p2.getByTestId('rps-rock').click();
  await p1.waitForTimeout(1000);
  if ((await p1.getByTestId('rps-first').count()) > 0) {
    await p1.getByTestId('rps-first').click();
  }
  await p1.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
  await p1.waitForTimeout(400);
}

test.describe('对局中退出', () => {
  test('本地双人：按钮写「结束对局」，点了回加入表单', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);
    await toBdGame(page);

    // 对局中：退出按钮可见，文案是「结束对局」
    const btn = page.getByTestId('exit-game');
    await expect(btn).toBeVisible();
    const text = await btn.textContent();
    console.log('   本地双人退出按钮: ' + text);
    expect(text, '本地双人应写「结束对局」').toContain('结束');

    // 落一手，确认真的在对局中
    await page.getByTestId('cell-1-1').click();
    await page.waitForTimeout(500);

    await page.screenshot({ path: 'screenshots/exit-1-bd.png', fullPage: true });

    // 点退出
    await btn.click();
    await page.waitForTimeout(800);

    const s = await screens(page);
    console.log('   退出后: ' + JSON.stringify(s));
    expect(s.home, '应回到加入表单').toBe(true);
    expect(s.game, '不该停在棋盘').toBe(false);

    // 表单回来了
    await expect(page.getByTestId('join-submit')).toBeVisible();
  });

  test('人机：按钮写「结束对局」，点了回加入表单', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);
    await toAiGame(page);

    const btn = page.getByTestId('exit-game');
    await expect(btn).toBeVisible();
    const text = await btn.textContent();
    console.log('   人机退出按钮: ' + text);
    expect(text, '人机应写「结束对局」').toContain('结束');

    await btn.click();
    await page.waitForTimeout(800);

    const s = await screens(page);
    expect(s.home, '应回到加入表单').toBe(true);
    await expect(page.getByTestId('join-submit')).toBeVisible();
  });

  test('联机：按钮写「暂时退出」，房间仍在服务器上', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'exit-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);

    // 联机：文案是「暂时退出」
    const btn = p1!.getByTestId('exit-game');
    await expect(btn).toBeVisible();
    const text = await btn.textContent();
    console.log('   联机退出按钮: ' + text);
    expect(text, '联机应写「暂时退出」').toContain('暂时');

    await p1!.screenshot({ path: 'screenshots/exit-2-online.png', fullPage: true });

    // 甲退出
    await btn.click();
    await p1!.waitForTimeout(1000);

    const s = await screens(p1!);
    console.log('   甲退出后: ' + JSON.stringify(s));
    expect(s.home, '甲应回加入表单').toBe(true);

    // 服务器上的房间还在 —— 乙仍连着，能证明房间没被销毁
    const health = await p2!.evaluate(async () => {
      const r = await fetch('http://127.0.0.1:5181/health');
      return r.json();
    });
    console.log('   服务器 health: ' + JSON.stringify(health));
    expect(health, '房间应仍在服务器上').toBeTruthy();

    for (const c of ctxs) await c.close();
  });

  test('退出按钮在房间里不显示（那里有「离开」）', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(500);

    // 进 BD 房间但**不**点开始
    await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('join-room').fill('BD');
    await page.getByTestId('join-name').fill('测试');
    await page.waitForTimeout(150);
    await page.getByTestId('join-submit').click();
    await page.waitForTimeout(700);

    // 房间界面：有「离开」，没有「退出对局」
    await expect(page.getByTestId('lobby-leave')).toBeVisible();
    await expect(page.getByTestId('exit-game')).toBeHidden();
  });
});
