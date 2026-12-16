import { test, expect, type Page } from '@playwright/test';

/**
 * 开局锁定 + 中途观战验收
 *
 * 三条规则：
 *
 *   1. 房主点「开始游戏」才进猜拳（别人点不到）
 *   2. 猜拳阶段**没有**准备/身份切换按钮（不是禁用，是不渲染）
 *   3. 开局后那两个人被锁定；其他人可以随时进来看
 */

const BASE = process.env['LOCK_URL'] ?? 'http://127.0.0.1:5180';
const WS = 'ws://127.0.0.1:5181';

async function enter(page: Page, room: string, name: string, spectate = false): Promise<void> {
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(300);
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 10_000 });
  await page.getByTestId('join-server').fill(WS);
  await page.getByTestId('join-room').fill(room);
  await page.getByTestId('join-name').fill(name);
  if (spectate) await page.getByTestId('join-spectate').check();
  await page.getByTestId('join-submit').click();

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const t = (await page.getByTestId('online-status').textContent().catch(() => '')) ?? '';
    if (t.includes('connected')) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`连不上（${name}）`);
}

async function role(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getRole?: () => string | null } };
    return w.__jiugong?.getRole?.() ?? null;
  });
}

async function phase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getPhase?: () => string | null } };
    return w.__jiugong?.getPhase?.() ?? null;
  });
}

/** 两人进房并都准备 */
async function prepareBoth(p1: Page, p2: Page, room: string): Promise<void> {
  await enter(p1, room, '甲');
  await enter(p2, room, '乙');
  await p1.waitForTimeout(1200);
  await p1.getByTestId('lobby-ready').click();
  await p2.getByTestId('lobby-ready').click();
  await p1.waitForTimeout(1200);
}

test.describe('开局锁定与中途观战', () => {
  test('房主点开始才进猜拳；猜拳阶段没有准备/身份按钮', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'lock-' + Date.now().toString().slice(-5);
    await prepareBoth(p1!, p2!, room);

    // 双方都准备后：房主有开始按钮，非房主没有
    const p1Start = await p1!.getByTestId('lobby-start').count();
    const p2Start = await p2!.getByTestId('lobby-start').count();
    console.log(`   开始按钮: 房主=${p1Start} 非房主=${p2Start}`);
    expect(p1Start, '房主应有开始按钮').toBe(1);
    expect(p2Start, '非房主不该有').toBe(0);

    // 还没点开始 → 仍是 waiting
    expect(await phase(p1!)).toBe('waiting');

    // 房主点开始 → 进猜拳
    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1200);
    expect(await phase(p1!), '进猜拳').toBe('rps');

    /*
     * 猜拳阶段：准备按钮、身份切换器**都不渲染**。
     *
     * 这是「其他按钮不能按」的最彻底做法 —— 不是 disabled，是根本不存在。
     * 用 count === 0 而不是 toBeDisabled，因为后者在元素不存在时也会失败，
     * 但语义上是「不该有」而不是「有但禁用」。
     */
    for (const [who, page] of [
      ['甲', p1!],
      ['乙', p2!],
    ] as const) {
      expect(await page.getByTestId('lobby-ready').count(), `${who}不该有准备按钮`).toBe(0);
      expect(await page.getByTestId('identity-switch').count(), `${who}不该有身份切换器`).toBe(0);
      expect(await page.getByTestId('lobby-start').count(), `${who}不该有开始按钮`).toBe(0);
    }

    // 猜拳按钮在
    await expect(p1!.getByTestId('rps-rock')).toBeVisible();

    // 离开按钮仍可用（不能把人困住）
    await expect(p1!.getByTestId('lobby-leave')).toBeVisible();

    await p1!.screenshot({ path: 'screenshots/lock-1-rps.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('开局后身份锁定：服务器也拒绝', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'lck2-' + Date.now().toString().slice(-5);
    await prepareBoth(p1!, p2!, room);

    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1000);

    // 猜拳阶段：直接调 sit/stand 应被服务器拒绝，角色不变
    const beforeRole = await role(p1!);
    await p1!.evaluate(() => {
      const w = window as unknown as {
        __jiugong?: { getOnlineClient?: () => { sit?: () => void; stand?: () => void } | null };
      };
      w.__jiugong?.getOnlineClient?.()?.stand?.();
    });
    await p1!.waitForTimeout(1200);

    expect(await role(p1!), '猜拳时离桌应被拒').toBe(beforeRole);

    for (const c of ctxs) await c.close();
  });

  test('对局进行中，观战者可以随时加入', async ({ browser }) => {
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, late] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!, late!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'late-' + Date.now().toString().slice(-5);
    await prepareBoth(p1!, p2!, room);

    // 开局：猜拳 → 选先手 → 进入 playing
    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1000);
    await p1!.getByTestId('rps-rock').click();
    await p2!.getByTestId('rps-scissors').click();
    await p1!.waitForTimeout(1200);
    await p1!.getByTestId('rps-first').click();
    await p1!.waitForTimeout(1200);

    expect(await phase(p1!), '应已进入对局').toBe('playing');

    // 对局已开始，第三人这时才进来观战
    await enter(late!, room, '晚到', true);
    await late!.waitForTimeout(1500);

    expect(await role(late!), '晚到的应是观战').toBe('spectator');
    console.log('   晚到者角色: ' + (await role(late!)));

    // 观战者能看到棋盘（playing 阶段 → 游戏界面）
    await expect(late!.locator('.jg-board')).toBeVisible();

    // 但看不到准备/身份按钮（他不在房间等待阶段）
    expect(await late!.getByTestId('lobby-ready').count()).toBe(0);

    await late!.screenshot({ path: 'screenshots/lock-2-late-spectator.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });
});
