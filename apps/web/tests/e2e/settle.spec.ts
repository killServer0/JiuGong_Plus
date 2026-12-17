import { test, expect, type Page } from '@playwright/test';

/**
 * 联机结算与解散
 *
 * ## 行为定义（按需求）
 *
 * ```
 * 对局结束 → 服务端**立即解散房间** → 双方停在结算界面看结果
 *         → 各自点退出 → 都回到「输入房间号」页面
 * ```
 *
 * 关键点：**房间不等所有人退出，结算界面一出现就解散了**。
 * 所以不存在「回房间再来一局」这条路 —— 想再来就重新输房间号。
 *
 * ## 与「对局进行中退出」的区别
 *
 *   进行中退出 → 暂时退出，房间保留 300 秒（还能回来接着打）
 *   结算界面退出 → 回输入房间号页面（房间已经没了）
 */

const BASE = process.env['SETTLE_URL'] ?? 'http://127.0.0.1:5180';
const WS = 'ws://127.0.0.1:5181';

interface State {
  status: string;
  moveCount: number;
  forced: number;
  chooser: number;
  owners: number[];
  cells: number[];
}

async function readState(page: Page): Promise<State> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __jiugong?: { getState?: () => Record<string, unknown>; isAiThinking?: () => boolean };
    };
    const s = (w.__jiugong?.getState?.() ?? {}) as Record<string, unknown>;
    return {
      status: (s['status'] as string) ?? 'unknown',
      moveCount: (s['moveCount'] as number) ?? -1,
      forced: (s['forced'] as number) ?? 0,
      chooser: (s['chooser'] as number) ?? 0,
      owners: (s['owners'] as number[]) ?? [],
      cells: (s['cells'] as number[]) ?? [],
    };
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
  await p2.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
  await p1.waitForTimeout(400);
}

async function playToEnd(p1: Page, p2: Page, maxSteps = 300): Promise<State> {
  let guard = 0;
  let lastCount = -1;
  let stuck = 0;

  while (guard++ < maxSteps) {
    const st = await readState(p1);
    if (st.status !== 'playing') return st;

    if (st.moveCount === lastCount) {
      stuck++;
      if (stuck > 12) {
        console.log(`   [放弃] 连续 ${stuck} 轮无进展，moveCount=${st.moveCount}`);
        return st;
      }
      await p1.waitForTimeout(250);
    } else {
      stuck = 0;
      lastCount = st.moveCount;
    }

    const turn = await p1.evaluate(() => {
      const w = window as unknown as { __jiugong?: { getState?: () => { turn: number } } };
      return w.__jiugong?.getState?.()?.turn ?? 1;
    });

    // 待指定 → 占领者；正常落子 → turn 方
    const actor: 1 | 2 =
      st.chooser !== 0 ? ((st.chooser as 1 | 2) ?? 1) : turn === 1 ? 1 : 2;
    const page = actor === 1 ? p1 : p2;

    // 点 UI 上真正可点的格子
    let clicked = false;
    outer: for (let b = 1; b <= 9; b++) {
      for (let c = 1; c <= 9; c++) {
        const cell = page.getByTestId(`cell-${b}-${c}`);
        if ((await cell.count()) === 0) continue;
        if (await cell.isDisabled()) continue;
        await cell.click();
        clicked = true;
        break outer;
      }
    }

    if (!clicked) {
      await p1.waitForTimeout(300);
      continue;
    }

    const before = st.moveCount;
    try {
      await expect
        .poll(async () => (await readState(p1)).moveCount, { timeout: 6_000 })
        .toBeGreaterThan(before);
    } catch {
      await p1.waitForTimeout(400);
    }
  }
  return readState(p1);
}

test.describe('联机结算与解散', () => {
  test('对局结束后停在结算界面，且房间已解散', async ({ browser }) => {
    test.setTimeout(240_000);
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'dis-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);

    const ended = await playToEnd(p1!, p2!);
    console.log('   联机终局: status=' + ended.status + ' moveCount=' + ended.moveCount);
    expect(ended.status, '应走到终局').not.toBe('playing');

    // 停在棋盘（结算界面）
    await p1!.waitForTimeout(2500);
    const s = await screens(p1!);
    console.log('   终局 2.5 秒后: ' + JSON.stringify(s));
    expect(s.game, '应停在棋盘（结算界面）').toBe(true);
    expect(s.home, '不该自动回房间').toBe(false);

    // 状态条显示结果
    const status = (await p1!.getByTestId('status').textContent()) ?? '';
    console.log('   结算状态条: ' + status.slice(0, 50));
    expect(status).not.toContain('落子');

    /*
     * 关键断言：房间**已经解散**。
     *
     * 服务端在对局结束那一刻就删了房间，不等所有人退出。
     * 用 /health 看 rooms 计数，或用 roomRemainMs。
     */
    const remain = await p1!.evaluate(async (rid) => {
      const r = await fetch('http://127.0.0.1:5181/health');
      const h = (await r.json()) as { rooms: number };
      return { rooms: h.rooms, rid };
    }, room);
    console.log('   服务器 rooms: ' + remain.rooms + '（房间 ' + room + '）');

    /*
     * ⚠️ rooms 可能包含其它测试残留的房间，不能断言等于 0。
     * 改为验证「这个房间没了」—— 用一个已知的探测方式：
     * 第三人用同房间号进来，应当是**新房间**（房间号可重用）。
     */
    const ctxProbe = await browser.newContext();
    const probe = await ctxProbe.newPage();
    await probe.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
    await probe.waitForTimeout(400);

    await probe.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
    await probe.getByTestId('join-server').fill(WS);
    await probe.getByTestId('join-room').fill(room);
    await probe.getByTestId('join-name').fill('探针');
    await probe.waitForTimeout(150);
    await probe.getByTestId('join-submit').click();
    await probe.waitForTimeout(1200);

    // 新房间里只有探针一个人（座位 2 空着）—— 证明旧房间确实没了
    const seat2 = await probe.getByTestId('lobby-seat-2').textContent();
    console.log('   探针视角 座位2: ' + seat2);
    expect(seat2, '旧房间应已解散（座位2 空）').toContain('空');

    await ctxProbe.close();

    await p1!.screenshot({ path: 'screenshots/settle-1-over.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('结算界面点退出 → 回到输入房间号页面', async ({ browser }) => {
    test.setTimeout(240_000);
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'out-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);
    await playToEnd(p1!, p2!);
    expect((await readState(p1!)).status).not.toBe('playing');

    // 甲在结算界面点退出
    await p1!.getByTestId('exit-game').click();
    await p1!.waitForTimeout(1200);

    const s1 = await screens(p1!);
    console.log('   甲退出后: ' + JSON.stringify(s1));
    expect(s1.home, '应回到加入表单').toBe(true);
    expect(s1.game, '不该停在棋盘').toBe(false);

    /*
     * 关键：界面是**加入表单**（输入房间号），不是房间内座位表。
     *
     * 房间已解散，所以没有「回房间」这条路。
     */
    await expect(p1!.getByTestId('join-submit'), '应看到加入表单').toBeVisible();
    await expect(p1!.getByTestId('join-room'), '应能输入房间号').toBeVisible();

    /*
     * 断言「当前是表单视图」而不是「座位表隐藏」。
     *
     * `lobby` 是同一个容器，内部在「加入表单」与「房间内座位表」之间切换 ——
     * 元素本身一直存在，用 data-view 区分才准。
     */
    const view = await p1!.evaluate(() => {
      const el = document.querySelector('[data-testid="lobby"]');
      return el?.getAttribute('data-view') ?? null;
    });
    console.log('   当前视图: ' + view);
    expect(view, '应是加入表单视图').toBe('join');

    // 连接已断开
    const online = (await p1!.getByTestId('online-status').textContent().catch(() => '')) ?? '';
    console.log('   连接状态: ' + online);
    expect(online, '连接应已断开').not.toContain('connected');

    await p1!.screenshot({ path: 'screenshots/settle-2-backform.png', fullPage: true });

    // 乙那边仍是结算界面（房间解散不影响他看结果）
    const s2 = await screens(p2!);
    console.log('   乙（未退出）: ' + JSON.stringify(s2));
    expect(s2.game, '乙应还在结算界面').toBe(true);

    // 乙也退出 → 也回加入表单
    await p2!.getByTestId('exit-game').click();
    await p2!.waitForTimeout(1200);
    const s2After = await screens(p2!);
    console.log('   乙退出后: ' + JSON.stringify(s2After));
    expect(s2After.home, '乙也应回加入表单').toBe(true);
    await expect(p2!.getByTestId('join-submit')).toBeVisible();

    for (const c of ctxs) await c.close();
  });

  test('对局进行中点退出仍是「暂时退出」（房间保留）', async ({ browser }) => {
    test.setTimeout(150_000);
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'mid2-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);

    await p1!.getByTestId('cell-1-1').click();
    await p1!.waitForTimeout(700);
    expect((await readState(p1!)).status, '应还在进行中').toBe('playing');

    await p1!.getByTestId('exit-game').click();
    await p1!.waitForTimeout(1200);

    const s = await screens(p1!);
    console.log('   中途退出后: ' + JSON.stringify(s));
    expect(s.home, '应回到加入表单').toBe(true);

    const online = (await p1!.getByTestId('online-status').textContent().catch(() => '')) ?? '';
    expect(online, '连接应已断开').not.toContain('connected');

    // 房间仍在服务器上（乙还连着）—— 与结算退出不同
    const health = await p2!.evaluate(async () => {
      const r = await fetch('http://127.0.0.1:5181/health');
      return r.json();
    });
    const h = health as { rooms: number; clients: number };
    console.log(`   服务器 rooms=${h.rooms} clients=${h.clients}`);
    expect(h.clients, '乙仍连着').toBeGreaterThanOrEqual(1);

    for (const c of ctxs) await c.close();
  });
});
