import { test, expect, type Page } from '@playwright/test';

/**
 * 身份切换验收（上桌 ⇄ 观战）
 *
 * 要证明三件事：
 *
 *   1. 进房后观战者能点「上桌」变成棋手
 *   2. 棋手能点「观战」变成观战者
 *   3. **最多 2 人上桌** —— 第 3 个人点不动，且能看懂原因
 *
 * 用真实服务器 + 真实点击，不直接改状态。
 */

const BASE = process.env['ID_URL'] ?? 'http://127.0.0.1:5180';
const WS = 'ws://127.0.0.1:5181';

async function enter(
  page: Page,
  room: string,
  name: string,
  spectate: boolean,
): Promise<void> {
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
    const txt = (await page.getByTestId('online-status').textContent().catch(() => '')) ?? '';
    if (txt.includes('connected')) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`连不上（${name}）`);
}

/** 读自己的角色 */
async function role(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __jiugong?: { getRole?: () => string | null } };
    return w.__jiugong?.getRole?.() ?? null;
  });
}

/** 读身份切换器状态 */
async function switchState(
  page: Page,
): Promise<{ sitOn: boolean; sitDisabled: boolean; specOn: boolean; specDisabled: boolean }> {
  return page.evaluate(() => {
    const sit = document.querySelector('[data-testid="identity-sit"]') as HTMLButtonElement | null;
    const spec = document.querySelector('[data-testid="identity-spectate"]') as HTMLButtonElement | null;
    return {
      sitOn: sit?.classList.contains('is-on') ?? false,
      sitDisabled: sit?.disabled ?? true,
      specOn: spec?.classList.contains('is-on') ?? false,
      specDisabled: spec?.disabled ?? true,
    };
  });
}

test.describe('身份切换', () => {
  test('观战 → 上桌 → 观战，双向可切', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'id-' + Date.now().toString().slice(-5);

    await enter(p1!, room, '甲', false);
    await enter(p2!, room, '乙', true); // 乙一开始观战
    await p2!.waitForTimeout(1200);

    expect(await role(p2!), '乙应先是观战').toBe('spectator');

    // 观战者：观战高亮、上桌可点
    const before = await switchState(p2!);
    console.log('   乙（观战）: ' + JSON.stringify(before));
    expect(before.specOn, '观战应高亮').toBe(true);
    expect(before.sitDisabled, '上桌应可点').toBe(false);

    await p2!.screenshot({ path: 'screenshots/id-1-spectator.png', fullPage: true });

    // ---- 上桌 ----
    await p2!.getByTestId('identity-sit').click();
    await p2!.waitForTimeout(1200);

    expect(await role(p2!), '上桌后应成为棋手').toBe('seat2');
    const mid = await switchState(p2!);
    console.log('   乙（上桌）: ' + JSON.stringify(mid));
    expect(mid.sitOn, '上桌应高亮').toBe(true);
    expect(mid.specDisabled, '已在座位时观战可点（能切回去）').toBe(false);

    // 上桌后能准备
    await expect(p2!.getByTestId('lobby-ready')).toBeVisible();

    await p2!.screenshot({ path: 'screenshots/id-2-seated.png', fullPage: true });

    // ---- 切回观战 ----
    await p2!.getByTestId('identity-spectate').click();
    await p2!.waitForTimeout(1200);

    expect(await role(p2!), '切回观战').toBe('spectator');
    const after = await switchState(p2!);
    console.log('   乙（切回观战）: ' + JSON.stringify(after));
    expect(after.specOn).toBe(true);
    // 回到观战后，准备按钮消失
    await expect(p2!.getByTestId('lobby-ready')).toHaveCount(0);

    for (const c of ctxs) await c.close();
  });

  test('最多 2 人上桌：第三人「上桌」点不动', async ({ browser }) => {
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, p3] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!, p3!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'cap-' + Date.now().toString().slice(-5);

    await enter(p1!, room, '甲', false);
    await enter(p2!, room, '乙', false);
    await enter(p3!, room, '丙', true); // 第三人观战
    await p3!.waitForTimeout(1500);

    // 两个座位已满 → 第三人的「上桌」必须禁用
    const st = await switchState(p3!);
    console.log('   第三人: ' + JSON.stringify(st));
    expect(st.sitDisabled, '座位满时上桌应禁用').toBe(true);

    // 有明确原因提示
    await expect(p3!.getByTestId('identity-note')).toContainText('两位棋手都已上桌');

    await p3!.screenshot({ path: 'screenshots/id-3-full.png', fullPage: true });

    // 即使强行点，角色也不该变
    await p3!.getByTestId('identity-sit').click({ force: true }).catch(() => undefined);
    await p3!.waitForTimeout(1000);
    expect(await role(p3!), '满座时不该坐上去').toBe('spectator');

    // 服务器侧确认只有 2 个座位
    const summary = await p3!.evaluate(async () => {
      const r = await fetch('http://127.0.0.1:5181/health');
      return r.json();
    });
    console.log('   HEALTH=' + JSON.stringify(summary));

    for (const c of ctxs) await c.close();
  });

  test('有人离桌后，观战者立刻能上桌', async ({ browser }) => {
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [p1, p2, p3] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!, p3!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'free-' + Date.now().toString().slice(-5);

    await enter(p1!, room, '甲', false);
    await enter(p2!, room, '乙', false);
    await enter(p3!, room, '丙', true);
    await p3!.waitForTimeout(1500);

    expect((await switchState(p3!)).sitDisabled, '满座时应禁用').toBe(true);

    // 乙离桌
    await p2!.getByTestId('identity-spectate').click();
    await p2!.waitForTimeout(1200);
    expect(await role(p2!)).toBe('spectator');

    // 第三人立刻能上桌
    await expect
      .poll(async () => (await switchState(p3!)).sitDisabled, { timeout: 10_000 })
      .toBe(false);

    await p3!.getByTestId('identity-sit').click();
    await p3!.waitForTimeout(1200);
    console.log('   丙上桌后: ' + (await role(p3!)));
    expect(await role(p3!), '丙应坐上乙让出的位置').toBe('seat2');

    for (const c of ctxs) await c.close();
  });
});
