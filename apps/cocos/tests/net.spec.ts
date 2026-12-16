import { test, expect, type Page } from '@playwright/test';
import { GameServer } from '@jiugong/server';

/**
 * Cocos 版联机验收
 *
 * 验证 Cocos 宿主真的能联机 —— 不只看「代码打包了没有」，
 * 而是**两个 Cocos 客户端连同一房间、落子、状态同步**。
 *
 * 复用与 Web 版完全相同的 `OnlineClient`（同一份源码），
 * 所以这里验证的是「渲染层换了，联机逻辑不变」。
 */

let server: GameServer | null = null;
let wsUrl = '';

test.beforeAll(async () => {
  server = new GameServer(0, { maxSpectators: 10 });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  wsUrl = `ws://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  if (server) await server.close();
  server = null;
});

/** 等引擎与场景就绪 */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      Boolean(
        (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.(),
      ),
    { timeout: 45_000 },
  );
  // 等 GameRoot.start() 建完 UI
  await page.waitForTimeout(2000);
}

/** 通过调试 API 连接 */
async function connect(page: Page, room: string, name: string): Promise<void> {
  await page.evaluate(
    ([url, r, n]) => {
      (window as unknown as { __cocosConnect: (a: string, b: string, c: string) => void }).__cocosConnect(
        url as string,
        r as string,
        n as string,
      );
    },
    [wsUrl, room, name],
  );
  await page.waitForTimeout(2200);
}

/** 读角色 */
async function role(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __cocosRole: () => string }).__cocosRole());
}

/** 读棋盘状态 */
async function board(page: Page): Promise<{ moveCount: number; cells: number[] } | null> {
  return page.evaluate(() =>
    (
      window as unknown as { __cocosBoard: () => { moveCount: number; cells: number[] } | null }
    ).__cocosBoard(),
  );
}

/** 读连接状态 */
async function seatState(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __cocosSeat: () => string }).__cocosSeat());
}

test.describe('Cocos 联机', () => {
  test('场景里有联机面板与棋盘', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    const nodes = await page.evaluate(() => {
      const w = window as unknown as { cc?: { director?: { getScene?: () => unknown } } };
      const scene = w.cc?.director?.getScene?.();
      if (!scene) return [];

      type N = { name?: string; children?: N[] };
      const names: string[] = [];
      const walk = (n: N): void => {
        if (n?.name) names.push(n.name);
        for (const c of n?.children ?? []) walk(c);
      };
      walk(scene as N);
      return names;
    });

    expect(nodes, '应有 GameRoot').toContain('GameRoot');
    expect(nodes, '应有棋盘').toContain('Board');
    expect(nodes, '应有联机面板').toContain('NetPanel');
    expect(nodes.some((n) => n.startsWith('Input-')), '应有输入框').toBe(true);
    expect(nodes.some((n) => n.startsWith('Btn-')), '应有按钮').toBe(true);

    // 调试 API 就位
    const api = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return {
        connect: typeof w['__cocosConnect'],
        submit: typeof w['__cocosSubmit'],
        sit: typeof w['__cocosSit'],
      };
    });
    expect(api.connect).toBe('function');
    expect(api.submit).toBe('function');
    expect(api.sit).toBe('function');
  });

  test('两个客户端连同一房间，各坐一个座位', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [pA, pB] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [pA!, pB!]) await p!.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(pA!);
    await ready(pB!);

    await connect(pA!, 'cocos-seat', 'AAA');
    await connect(pB!, 'cocos-seat', 'BBB');

    expect(await seatState(pA!), 'A 应已连接').toBe('connected');
    expect(await seatState(pB!), 'B 应已连接').toBe('connected');

    expect(await role(pA!), 'A 应坐座位1').toBe('seat1');
    expect(await role(pB!), 'B 应坐座位2').toBe('seat2');

    const summary = server?.summary('cocos-seat');
    expect(summary?.seat1).toBe('AAA');
    expect(summary?.seat2).toBe('BBB');

    for (const c of ctxs) await c.close();
  });

  test('A 落子后 B 的棋盘同步', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [pA, pB] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [pA!, pB!]) await p!.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(pA!);
    await ready(pB!);

    await connect(pA!, 'cocos-sync', 'AAA');
    await connect(pB!, 'cocos-sync', 'BBB');

    // A 提交落子
    const ok = await pA!.evaluate(() =>
      (window as unknown as { __cocosSubmit: (a: unknown) => boolean }).__cocosSubmit({
        type: 'drop',
        board: 1,
        cell: 1,
      }),
    );
    expect(ok, 'A 的提交应被接受').toBe(true);

    // 等服务器广播 + 两端渲染
    await pA!.waitForTimeout(2000);

    const a = await board(pA!);
    const b = await board(pB!);

    expect(a?.moveCount, 'A 棋盘应更新').toBe(1);
    expect(b?.moveCount, 'B 棋盘应同步').toBe(1);
    expect(a?.cells[0], 'A 应看到宫1格1 的子').toBe(1);
    expect(b?.cells[0], 'B 应看到同一子').toBe(1);

    // 服务器权威确认
    expect(server?.summary('cocos-sync')?.actionCount).toBe(1);

    for (const c of ctxs) await c.close();
  });

  test('第三个客户端自动转观战，且不能落子', async ({ browser }) => {
    const ctxs = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [pA, pB, pC] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [pA!, pB!, pC!]) await p!.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    for (const p of [pA!, pB!, pC!]) await ready(p);

    await connect(pA!, 'cocos-spec', 'AAA');
    await connect(pB!, 'cocos-spec', 'BBB');
    await connect(pC!, 'cocos-spec', 'CCC');

    expect(await role(pA!)).toBe('seat1');
    expect(await role(pB!)).toBe('seat2');
    expect(await role(pC!), '第三人应被降级为观战').toBe('spectator');

    const summary = server?.summary('cocos-spec');
    expect(summary?.spectatorCount, '应有 1 个观战者').toBe(1);

    // 观战者尝试落子 → 本地就应被拒（enableOnline 里判断了角色）
    const specOk = await pC!.evaluate(() =>
      (window as unknown as { __cocosSubmit: (a: unknown) => boolean }).__cocosSubmit({
        type: 'drop',
        board: 1,
        cell: 1,
      }),
    );
    // 调试接口直接调 client.submit，会发出去；服务器会拒绝观战者
    // 所以这里验证的是「服务器上的动作数不会因为观战者而增加」
    await pC!.waitForTimeout(1500);
    const after = server?.summary('cocos-spec')?.actionCount ?? 0;
    expect(after, '观战者的动作不应被服务器接受').toBe(0);

    for (const c of ctxs) await c.close();
  });

  test('观战者可以上桌（空位存在时）', async ({ browser }) => {
    const ctxs = await Promise.all([browser.newContext(), browser.newContext()]);
    const [pA, pC] = await Promise.all(ctxs.map((c) => c.newPage()));

    for (const p of [pA!, pC!]) await p!.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(pA!);
    await ready(pC!);

    await connect(pA!, 'cocos-sit', 'AAA');
    await connect(pC!, 'cocos-sit', 'CCC'); // 空位，应直接坐下

    expect(await role(pA!)).toBe('seat1');
    expect(await role(pC!), '有空位应直接坐下').toBe('seat2');

    // A 离桌 → 变观战
    await pA!.evaluate(() => (window as unknown as { __cocosStand: () => void }).__cocosStand());
    await pA!.waitForTimeout(1500);
    expect(await role(pA!), 'A 离桌后应变成观战').toBe('spectator');

    // A 上桌 → 回到座位（seat1 已空）
    await pA!.evaluate(() => (window as unknown as { __cocosSit: () => void }).__cocosSit());
    await pA!.waitForTimeout(1500);
    expect(await role(pA!), 'A 上桌后应回到座位').toBe('seat1');

    for (const c of ctxs) await c.close();
  });
});
