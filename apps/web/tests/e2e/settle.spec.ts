import { test, expect, type Page } from '@playwright/test';

/**
 * 联机：对局结束后停在结算界面，点退出回房间
 *
 * ## 行为定义
 *
 * | 时机 | 点「退出」的结果 |
 * |---|---|
 * | 对局**进行中** | 暂时退出（断开，房间保留 300 秒） |
 * | 对局**已结束**（结算界面） | 回房间（连接不断，双方都在，能再来一局） |
 *
 * ## 为什么区分
 *
 * 打完一局后最自然的下一步是「再来一局」，而不是「退出重进」。
 * 但中途跑了属于「暂时离开」，房间得留着等你回来 —— 两者后果不同。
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
      __jiugong?: { getState?: () => State; isAiThinking?: () => boolean };
    };
    const s = w.__jiugong?.getState?.();
    return {
      status: (s?.['status'] as string) ?? 'unknown',
      moveCount: (s?.['moveCount'] as number) ?? -1,
      forced: (s?.['forced'] as number) ?? 0,
      chooser: (s?.['chooser'] as number) ?? 0,
      owners: (s?.['owners'] as number[]) ?? [],
      cells: (s?.['cells'] as number[]) ?? [],
    };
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

  // 猜拳：甲出布、乙出石头 → 甲赢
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

/**
 * 双方轮流随便落子直到终局。
 *
 * 联机是服务器权威，两个页面都要能读到同一状态 ——
 * 用 p1 的状态判断是否结束。
 */
async function playToEnd(p1: Page, p2: Page, maxSteps = 300): Promise<State> {
  let guard = 0;
  let lastCount = -1;
  let stuck = 0;

  while (guard++ < maxSteps) {
    const st = await readState(p1);
    if (st.status !== 'playing') return st;

    // 没进展就记一次；连续多次没进展说明真的卡住了
    if (st.moveCount === lastCount) {
      stuck++;
      if (stuck > 12) {
        console.log(`   [放弃] 连续 ${stuck} 轮无进展，moveCount=${st.moveCount} forced=${st.forced}`);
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

    /*
     * 谁来操作。
     *
     * 两种情形不同：
     *   待指定（`chooser !== 0`）→ **占领者**那一方点宫，不一定是 turn 方
     *   正常落子                → turn 那一方
     *
     * 用错页面会被服务器拒（`chooser` 与请求者不匹配），表现为「点了没反应」。
     */
    const actor: 1 | 2 =
      st.chooser !== 0 ? ((st.chooser as 1 | 2) ?? 1) : turn === 1 ? 1 : 2;
    const page = actor === 1 ? p1 : p2;

    /*
     * 点 UI 上**真正可点**的格子。
     *
     * 不自己算 forced / owners —— 那等于把内核规则抄一遍，抄错了就点不动。
     * UI 的 disabled 状态已经是内核判定的结果，直接用它最可靠。
     */
    let clicked = false;
    let clickedB = 0;
    let clickedC = 0;

    outer: for (let b = 1; b <= 9; b++) {
      for (let c = 1; c <= 9; c++) {
        const cell = page.getByTestId(`cell-${b}-${c}`);
        if ((await cell.count()) === 0) continue;
        if (await cell.isDisabled()) continue;
        await cell.click();
        clicked = true;
        clickedB = b;
        clickedC = c;
        break outer;
      }
    }

    if (!clicked) {
      /*
       * 没有可点的格 —— 多半是**待指定**状态（`chooser !== 0`）。
       *
       * 此时由某宫的占领者挑一个「发配对手过去的宫」。
       *
       * ⚠️ 直接走 window API，不点 DOM：
       * `.jg-sub--selectable` 类会同时挂在多个宫上（所有活宫都可选），
       * 点第一个不一定能命中「当前占领者能指定的那个」，
       * 而且点击的落点依赖布局。API 走的是同一条 apply() 路径，更可靠。
       */
      /*
       * 待指定时，**发指令的是占领者那一方**，不一定是当前 turn 那一方。
       *
       * `chooser` 就是要指定的玩家（1 或 2）：
       *   chooser=1 → 甲点宫
       *   chooser=2 → 乙点宫
       *
       * 走错页面会被 apply() 拒掉（chooser 与本地 state 不匹配），表现为「点了没反应」。
       */
      const chooserPage = st.chooser === 2 ? p2 : p1;

      const designated = await chooserPage.evaluate(() => {
        const w = window as unknown as {
          __jiugong?: {
            getState?: () => { chooser: number; owners: number[]; turn: number };
            designate?: (player: number, board: number) => void;
          };
        };
        const s = w.__jiugong?.getState?.();
        if (!s || s.chooser === 0) return false;

        // 找一个还活着的宫（owners === 0）
        const idx = s.owners.findIndex((o) => o === 0);
        if (idx < 0) return false;

        w.__jiugong?.designate?.(s.chooser, idx + 1);
        return true;
      });

      if (designated) {
        const beforeD = st.moveCount;
        try {
          await expect
            .poll(async () => {
              const now = await readState(p1);
              // 指定成功后 chooser 归零，或者步数变了
              return now.chooser === 0 || now.moveCount !== beforeD;
            }, { timeout: 6_000 })
            .toBe(true);
        } catch {
          console.log(`   [指定未生效] chooser=${st.chooser} owners=${JSON.stringify(st.owners)}`);
        }
        continue;
      }

      console.log(`   [无可落点] turn=${turn} forced=${st.forced} chooser=${st.chooser}`);
      return st;
    }

    // 等服务器广播回来（联机不本地预演）
    const before = st.moveCount;
    try {
      await expect
        .poll(async () => (await readState(p1)).moveCount, { timeout: 6_000 })
        .toBeGreaterThan(before);
    } catch {
      // 这一次没生效（可能被拒后 resync 中）—— 让它重试，不抛错
      console.log(`   [重试] 宫${clickedB}格${clickedC} 未生效，继续`);
      await p1.waitForTimeout(400);
    }
  }
  return readState(p1);
}

test.describe('联机结算与回房间', () => {
  test('对局结束后停在结算界面（不自动回房间）', async ({ browser }) => {
    test.setTimeout(180_000);
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'settle-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);

    const ended = await playToEnd(p1!, p2!);
    console.log('   联机终局: ' + JSON.stringify(ended));
    expect(ended.status, '应走到终局').not.toBe('playing');

    /*
     * 关键：终局后**停在棋盘**，不自动回房间。
     *
     * 等 3 秒（远超本地房间的 1.5 秒自动回退），确认它没动。
     */
    await p1!.waitForTimeout(3000);

    const s = await screens(p1!);
    console.log('   终局 3 秒后: ' + JSON.stringify(s));
    expect(s.game, '应停在棋盘（结算界面）').toBe(true);
    expect(s.home, '不该自动回房间').toBe(false);

    // 阶段仍是 playing（服务端还没退）
    expect(await phase(p1!), '阶段应仍是 playing').toBe('playing');

    // 状态条显示结果
    const status = (await p1!.getByTestId('status').textContent()) ?? '';
    console.log('   结算状态条: ' + status.slice(0, 50));
    expect(status).not.toContain('落子');

    // 退出按钮此时应写「回房间」的语义提示
    const btn = p1!.getByTestId('exit-game');
    await expect(btn).toBeVisible();

    await p1!.screenshot({ path: 'screenshots/settle-1-over.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('结算界面点退出 → 双方都回到房间', async ({ browser }) => {
    test.setTimeout(200_000);
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'back-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);

    await playToEnd(p1!, p2!);
    expect((await readState(p1!)).status).not.toBe('playing');

    // 甲在结算界面点退出
    await p1!.getByTestId('exit-game').click();
    await p1!.waitForTimeout(1500);

    /*
     * 甲应回到房间界面 —— 但**连接没断**，房间还在。
     *
     * 这是与「暂时退出」的本质区别：那个会断开连接回加入表单，
     * 这个是留在房间里，只是阶段退回 waiting。
     */
    const s1 = await screens(p1!);
    console.log('   甲退出后: ' + JSON.stringify(s1));
    expect(s1.home, '甲应回到房间界面').toBe(true);
    expect(s1.game, '甲不该停在棋盘').toBe(false);

    expect(await phase(p1!), '阶段应退回 waiting').toBe('waiting');

    // 甲仍在房间里（能看到座位表，不是加入表单）
    await expect(p1!.getByTestId('lobby')).toBeVisible();
    await expect(p1!.getByTestId('lobby-ready')).toBeVisible();

    // 乙也应同步回到房间（服务端广播了 seats）
    await expect
      .poll(async () => (await screens(p2!)).home, { timeout: 10_000 })
      .toBe(true);
    console.log('   乙也回到房间: ' + JSON.stringify(await screens(p2!)));

    // 双方座位都还在（没被踢出）
    const seat1 = await p1!.getByTestId('lobby-seat-1').textContent();
    const seat2 = await p1!.getByTestId('lobby-seat-2').textContent();
    console.log(`   座位1: ${seat1}`);
    console.log(`   座位2: ${seat2}`);
    expect(seat1, '甲仍在座位 1').toContain('甲');
    expect(seat2, '乙仍在座位 2').toContain('乙');

    await p1!.screenshot({ path: 'screenshots/settle-2-backroom.png', fullPage: true });

    // ---- 能直接再来一局 ----
    await p1!.getByTestId('lobby-ready').click();
    await p2!.getByTestId('lobby-ready').click();
    await p1!.waitForTimeout(900);
    await expect(p1!.getByTestId('lobby-start')).toBeEnabled();

    await p1!.getByTestId('lobby-start').click();
    await p1!.waitForTimeout(1000);

    expect(await phase(p1!), '第二局应进入猜拳').toBe('rps');
    console.log('   第二局阶段: ' + (await phase(p1!)));

    await p1!.screenshot({ path: 'screenshots/settle-3-second.png', fullPage: true });

    for (const c of ctxs) await c.close();
  });

  test('对局进行中点退出仍是「暂时退出」（两条路不混）', async ({ browser }) => {
    test.setTimeout(150_000);
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [p1, p2] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [p1!, p2!]) {
      await p!.goto(BASE, { waitUntil: 'networkidle', timeout: 60_000 });
      await p!.waitForTimeout(400);
    }

    const room = 'mid-' + Date.now().toString().slice(-5);
    await toOnlineGame(p1!, p2!, room);

    // 落一手让对局真的进行中（但远未结束）
    await p1!.getByTestId('cell-1-1').click();
    await p1!.waitForTimeout(600);
    expect((await readState(p1!)).status, '应还在进行中').toBe('playing');

    await p1!.getByTestId('exit-game').click();
    await p1!.waitForTimeout(1200);

    const s = await screens(p1!);
    console.log('   中途退出后: ' + JSON.stringify(s));

    // 中途退出 = 断开连接回加入表单（与结算界面退出不同）
    expect(s.home, '应回到加入表单').toBe(true);

    // 状态条应显示未连接（连接真的断了）
    const online = (await p1!.getByTestId('online-status').textContent().catch(() => '')) ?? '';
    console.log('   连接状态: ' + online);
    expect(online, '连接应已断开').not.toContain('connected');

    for (const c of ctxs) await c.close();
  });
});
