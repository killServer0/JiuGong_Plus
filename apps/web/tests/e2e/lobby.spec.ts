import { test, expect, type Page } from '@playwright/test';

/**
 * YGOMobile 式房间流程验收
 *
 * 完整走一遍：
 *   进房 → 双方准备 → 房主开始 → 猜拳 → 赢家选先后手 → 开始下棋
 *
 * 每一步都截图留档。
 */

const WEB = process.env['LOBBY_WEB'] ?? 'http://127.0.0.1:5180';
const WS = process.env['LOBBY_WS'] ?? 'ws://127.0.0.1:5181';

/** 进房（联机模式） */
async function joinRoom(page: Page, room: string, name: string): Promise<void> {
  await page.getByTestId('server-input').fill(WS);
  await page.getByTestId('room-input').fill(room);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(500);
  await expect
    .poll(async () => (await page.getByTestId('online-status').textContent()) ?? '', { timeout: 15_000 })
    .toContain('connected');
}

/** 读当前阶段 */
async function phase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getPhase?: () => string | null } };
    return w.__jiugong?.getPhase?.() ?? null;
  });
}

test.describe('YGOMobile 式房间流程', () => {
  test('完整流程：进房 → 准备 → 开始 → 猜拳 → 选边 → 下棋', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(WEB, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(500);
    }

    const room = 'lobby-' + Date.now().toString().slice(-6);

    // ---- 1. 两人进同一房间 ----
    await joinRoom(p1!, room, '甲');
    await joinRoom(p2!, room, '乙');
    await p1!.waitForTimeout(1200);

    // 大厅应出现（waiting 阶段）
    await expect(p1!.getByTestId('lobby')).toBeVisible({ timeout: 10_000 });
    await expect(p2!.getByTestId('lobby')).toBeVisible({ timeout: 10_000 });

    expect(await phase(p1!), '应处于等待阶段').toBe('waiting');

    // 棋盘在大厅阶段应隐藏
    const boardHidden = await p1!.evaluate(() => document.querySelector('.jg-host')?.classList.contains('is-board-hidden') ?? false);
    console.log('   棋盘隐藏: ' + boardHidden);
    expect(boardHidden).toBe(true);

    await p1!.screenshot({ path: 'screenshots/lobby-1-waiting.png', fullPage: true });

    // ---- 2. 房主是先进来的人 ----
    const hostBadge1 = await p1!.getByTestId('lobby-host-badge').count();
    const hostBadge2 = await p2!.getByTestId('lobby-host-badge').count();
    console.log(`   房主徽章: 甲=${hostBadge1} 乙=${hostBadge2}`);
    expect(hostBadge1, '先来的甲是房主').toBe(1);
    expect(hostBadge2, '后来的乙不是房主').toBe(0);

    // ---- 3. 开始按钮初始应禁用 ----
    const startBtn = p1!.getByTestId('lobby-start');
    await expect(startBtn).toBeDisabled();
    console.log('   开始按钮初始禁用 ✓');

    // ---- 4. 双方准备 ----
    await p1!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(800);
    await p2!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(1200);

    // 两人都准备后，开始按钮应可用
    await expect(startBtn).toBeEnabled();
    console.log('   双方准备后开始按钮可用 ✓');

    await p1!.screenshot({ path: 'screenshots/lobby-2-ready.png', fullPage: true });

    // ---- 5. 房主开始 → 进入猜拳 ----
    await startBtn.click();
    await p1!.waitForTimeout(1200);

    expect(await phase(p1!), '应进入猜拳阶段').toBe('rps');
    await expect(p1!.getByTestId('lobby-rps')).toBeVisible();

    await p1!.screenshot({ path: 'screenshots/lobby-3-rps.png', fullPage: true });

    // ---- 6. 猜拳：甲出石头，乙出剪刀 → 甲赢 ----
    await p1!.getByTestId('rps-rock').click();
    await p1!.waitForTimeout(400);

    /*
     * 关键校验：甲出拳后，乙那边**不该从服务器拿到甲的手势**。
     *
     * ⚠️ 不能查 DOM 文本里有没有 ✊ —— 三个手势按钮本身就带这个图标，
     * 查文本必然为真。要查的是**服务器下发的 stage** 里 seat1 是否为 null。
     */
    const p2SeesHand = await p2!.evaluate(() => {
      const w = window as unknown as {
        __jiugong?: { getStage?: () => { rps?: { seat1?: string | null; seat2?: string | null } } | null };
      };
      const rps = w.__jiugong?.getStage?.()?.rps;
      // 任何一方的手势被对手看到都算泄露
      const leaked = Boolean(rps?.seat1) || Boolean(rps?.seat2);
      return { leaked, rps };
    });
    console.log('   乙拿到的 rps 数据: ' + JSON.stringify(p2SeesHand));
    expect(p2SeesHand.leaked, '对方出拳不该通过 stage 暴露').toBe(false);

    await p2!.getByTestId('rps-scissors').click();
    await p1!.waitForTimeout(1500);

    // ---- 7. 甲是赢家，应看到选边按钮 ----
    await expect(p1!.getByTestId('rps-first')).toBeVisible({ timeout: 10_000 });
    const p2HasChoose = await p2!.getByTestId('rps-first').count();
    expect(p2HasChoose, '输家不该看到选边按钮').toBe(0);

    await p1!.screenshot({ path: 'screenshots/lobby-4-rps-winner.png', fullPage: true });

    // ---- 8. 甲选先手 → 进入下棋 ----
    await p1!.getByTestId('rps-first').click();
    await p1!.waitForTimeout(1500);

    expect(await phase(p1!), '选边后应进入对局').toBe('playing');

    // 大厅隐藏、棋盘出现
    await expect(p1!.getByTestId('lobby')).toBeHidden({ timeout: 10_000 });
    const boardVisible = await p1!.evaluate(() => !document.querySelector('.jg-host')?.classList.contains('is-board-hidden'));
    console.log('   棋盘显示: ' + boardVisible);
    expect(boardVisible).toBe(true);

    await p1!.screenshot({ path: 'screenshots/lobby-5-playing.png', fullPage: true });

    // ---- 9. 能正常落子 ----
    await p1!.getByTestId('cell-1-1').click();
    await p1!.waitForTimeout(1500);

    const moves = await Promise.all(
      [p1!, p2!].map((p) =>
        p.evaluate(() => {
          const w = window as unknown as { __jiugong?: { getState?: () => { moveCount: number } } };
          return w.__jiugong?.getState?.()?.moveCount ?? -1;
        }),
      ),
    );
    console.log('   MOVES=' + JSON.stringify(moves));
    expect(moves, '落子应同步').toEqual([1, 1]);

    for (const c of ctxs) await c.close();
  });

  test('第三方进房是观战，不能准备', async ({ browser }) => {
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, p3] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!, p3!]) {
      await p!.goto(WEB, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(500);
    }

    const room = 'spec-' + Date.now().toString().slice(-6);
    await joinRoom(p1!, room, '甲');
    await joinRoom(p2!, room, '乙');
    await joinRoom(p3!, room, '观众');
    await p3!.waitForTimeout(1500);

    // 第三人应看到观战提示，没有准备按钮
    await expect(p3!.getByTestId('lobby-spectator-hint')).toBeVisible({ timeout: 10_000 });
    const readyCount = await p3!.getByTestId('lobby-ready').count();
    console.log('   观战者准备按钮数: ' + readyCount);
    expect(readyCount, '观战者没有准备按钮').toBe(0);

    // 观战者也不该是房主（他是第三个来的）
    const isHost = await p3!.getByTestId('lobby-host-badge').count();
    expect(isHost).toBe(0);

    await p3!.screenshot({ path: 'screenshots/lobby-6-spectator.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });
});
