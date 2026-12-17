import { test, expect, type Page } from '@playwright/test';

/**
 * 房间号驱动的三个入口验收
 *
 * | 房间号 | 模式 | 猜拳 |
 * |---|---|---|
 * | BD | 本地双人 | **不用** |
 * | AI / AI#N | 人机 | 要 |
 * | 其他 | 联机 | 要 |
 *
 * 关键断言：**所有对战都要经过房间与开始步骤**，没有例外。
 */

const BASE = process.env['RC_URL'] ?? 'http://127.0.0.1:5180';

/** 填房间号并进房 */
async function enter(page: Page, room: string, name = '测试'): Promise<void> {
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByTestId('join-room').fill(room);
  await page.getByTestId('join-name').fill(name);
  await page.waitForTimeout(250);
  await page.getByTestId('join-submit').click();
  await page.waitForTimeout(1200);
}

/** 两个界面谁可见 */
async function screens(page: Page): Promise<{ home: boolean; game: boolean }> {
  return page.evaluate(() => {
    const home = document.querySelector('[data-testid="screen-home"]') as HTMLElement | null;
    const game = document.querySelector('[data-testid="screen-game"]') as HTMLElement | null;
    const vis = (el: HTMLElement | null): boolean =>
      el !== null && !el.hidden && getComputedStyle(el).display !== 'none';
    return { home: vis(home), game: vis(game) };
  });
}

async function phase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getPhase?: () => string | null } };
    return w.__jiugong?.getPhase?.() ?? null;
  });
}

test.describe('房间号驱动', () => {
  test('BD：本地双人，进房就是 A/B 两人、都已准备、不用猜拳', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(600);

    // 初始：加入表单，不是棋盘
    const s0 = await screens(page);
    expect(s0.home, '初始该是房间界面').toBe(true);
    expect(s0.game, '不该直接进棋盘').toBe(false);

    await enter(page, 'BD');

    // 房间内：两个座位都有人
    await expect(page.getByTestId('lobby')).toBeVisible();
    const seat1 = await page.getByTestId('lobby-seat-1').textContent();
    const seat2 = await page.getByTestId('lobby-seat-2').textContent();
    console.log(`   座位1: ${seat1}`);
    console.log(`   座位2: ${seat2}`);
    expect(seat1).toContain('玩家 A');
    expect(seat2).toContain('玩家 B');

    // 两人都已准备
    expect(seat1, 'A 应已准备').toContain('已准备');
    expect(seat2, 'B 应已准备').toContain('已准备');

    // 房主（A）能直接开始
    await expect(page.getByTestId('lobby-start')).toBeEnabled();

    await page.screenshot({ path: 'screenshots/rc-1-bd-room.png', fullPage: true });

    // 点开始 → **直接进棋盘**（不猜拳）
    await page.getByTestId('lobby-start').click();
    await page.waitForTimeout(1500);

    const p = await phase(page);
    console.log('   BD 开始后阶段: ' + p);
    expect(p, 'BD 不该进猜拳').toBe('playing');

    const s1 = await screens(page);
    expect(s1.game, '应进棋盘').toBe(true);
    expect(s1.home).toBe(false);

    await page.screenshot({ path: 'screenshots/rc-2-bd-game.png', fullPage: true });
  });

  test('AI：进房有电脑、要准备、开始后猜拳', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(600);
    await enter(page, 'AI');

    await expect(page.getByTestId('lobby')).toBeVisible();
    const seat1 = await page.getByTestId('lobby-seat-1').textContent();
    const seat2 = await page.getByTestId('lobby-seat-2').textContent();
    console.log(`   座位1: ${seat1}`);
    console.log(`   座位2: ${seat2}`);
    expect(seat1).toContain('你');
    expect(seat2, 'AI 应在座位上等你').toContain('电脑');

    // AI 已准备，你还没
    expect(seat2).toContain('已准备');
    expect(seat1, '你还没准备').toContain('未准备');

    // 没准备时开始不可用
    await expect(page.getByTestId('lobby-start')).toBeDisabled();

    await page.screenshot({ path: 'screenshots/rc-3-ai-room.png', fullPage: true });

    // 准备后可以开始
    await page.getByTestId('lobby-ready').click();
    await page.waitForTimeout(800);
    await expect(page.getByTestId('lobby-start')).toBeEnabled();

    await page.getByTestId('lobby-start').click();
    await page.waitForTimeout(1200);

    const p = await phase(page);
    console.log('   AI 开始后阶段: ' + p);
    expect(p, '和 AI 打也要猜拳').toBe('rps');

    await page.screenshot({ path: 'screenshots/rc-4-ai-rps.png', fullPage: true });
  });

  test('AI#0 是简单，AI#3 是专家', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(600);

    // 输入时就有提示
    await page.getByTestId('join-room').fill('AI#0');
    await page.waitForTimeout(400);
    const hint0 = (await page.getByTestId('join-room-hint').textContent()) ?? '';
    console.log('   AI#0 提示: ' + hint0);
    expect(hint0).toContain('简单');

    await page.getByTestId('join-room').fill('AI#3');
    await page.waitForTimeout(400);
    const hint3 = (await page.getByTestId('join-room-hint').textContent()) ?? '';
    console.log('   AI#3 提示: ' + hint3);
    expect(hint3).toContain('专家');

    await page.getByTestId('join-room').fill('AI#4');
    await page.waitForTimeout(400);
    const hint4 = (await page.getByTestId('join-room-hint').textContent()) ?? '';
    console.log('   AI#4 提示: ' + hint4);
    expect(hint4, 'AI#4 应说明占中心').toContain('中心');

    await page.screenshot({ path: 'screenshots/rc-5-hint.png', fullPage: true });
  });

  test('AI#4 开局占中心宫中心格（让子不算一步）', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(600);
    await enter(page, 'AI#4');

    /*
     * 进房（还没开始）时检查预置。
     *
     * 两条断言：
     *   1. 中心格已被占（归 AI 那一方）
     *   2. moveCount 仍是 0 —— 「让子不算一步」的核心
     *
     * ⚠️ 不要断言 center === 2：AI 的执子方由猜拳选边决定，
     * 可能是 1 也可能是 2。这里只验「有人占了，且不算步数」。
     */
    const atRoom = await page.evaluate(() => {
      const w = window as unknown as {
        __jiugong?: { getState?: () => { cells: number[]; moveCount: number; turn: number } };
      };
      const s = w.__jiugong?.getState?.();
      if (!s) return null;
      // 宫 5 格 5 = 索引 (5-1)*9 + (5-1) = 40
      return { center: s.cells[40], moveCount: s.moveCount, turn: s.turn };
    });
    console.log('   进房时中心格: ' + JSON.stringify(atRoom));

    expect(atRoom, '应读到状态').not.toBeNull();
    expect(atRoom!.center, '中心格应被 AI 占据（非 0）').not.toBe(0);
    expect(atRoom!.moveCount, '让子不算一步 → 步数仍为 0').toBe(0);
    expect(atRoom!.turn, '让子不改变行棋方').toBe(1);

    await page.screenshot({ path: 'screenshots/rc-6-ai4-center.png', fullPage: true });
  });

  test('其他房间号 → 联机，需要对手', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForTimeout(600);

    await page.getByTestId('join-room').fill('1234');
    await page.waitForTimeout(400);
    const hint = (await page.getByTestId('join-room-hint').textContent()) ?? '';
    console.log('   1234 提示: ' + hint);
    expect(hint).toContain('联机');
  });
});
