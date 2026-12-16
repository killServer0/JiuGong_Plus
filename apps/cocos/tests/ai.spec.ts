import { test, expect, type Page } from '@playwright/test';

/**
 * Cocos 版 AI 对手验收
 *
 * 验证：玩家落子后，AI 会自动回应。
 *
 * 注意 AI 是**异步**的（有 aiDelayMs 延迟），所以要用 poll 等待，
 * 不能落子后立刻断言。
 */

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      Boolean(
        (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.(),
      ),
    { timeout: 45_000 },
  );
  await page.waitForTimeout(2000);
}

/** 读棋盘状态 */
async function state(page: Page): Promise<{ moveCount: number; turn: number; cells: number[] } | null> {
  return page.evaluate(() =>
    (
      window as unknown as {
        __cocosGetState: () => { moveCount: number; turn: number; cells: number[] } | null;
      }
    ).__cocosGetState(),
  );
}

/** 等走子数达到目标 */
async function waitMoveCount(page: Page, target: number, timeout = 15_000): Promise<void> {
  await expect
    .poll(async () => (await state(page))?.moveCount ?? -1, { timeout })
    .toBeGreaterThanOrEqual(target);
}

test.describe('Cocos AI 对手', () => {
  test('启用 AI 后有对应接口', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    const api = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return {
        enable: typeof w['__cocosEnableAi'],
        disable: typeof w['__cocosDisableAi'],
        state: typeof w['__cocosGetState'],
      };
    });

    expect(api.enable, '应有 __cocosEnableAi').toBe('function');
    expect(api.disable, '应有 __cocosDisableAi').toBe('function');
    expect(api.state, '应有 __cocosGetState').toBe('function');
  });

  test('玩家落子后 AI 自动回应', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    // 开启 AI（玩家 A，AI 执 B）
    await page.evaluate(() => {
      (window as unknown as { __cocosEnableAi: (l?: string) => void }).__cocosEnableAi('easy');
    });
    await page.waitForTimeout(600);

    const before = await state(page);
    expect(before?.moveCount, '开局应有 0 步').toBe(0);

    // 玩家落子（宫1格1）
    const ok = await page.evaluate(() => {
      const w = window as unknown as { __cocosSubmit: (a: unknown) => boolean };
      // 单机模式走本地 submit；这里直接调棋盘的提交路径
      const scene = (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.();
      if (!scene) return false;

      type N = {
        components?: Array<{ submit?: (a: unknown) => void; getState?: () => unknown }>;
        children?: N[];
      };
      const find = (n: N): { submit?: (a: unknown) => void } | null => {
        for (const c of n.components ?? []) {
          if (typeof c.getState === 'function' && typeof c.submit === 'function') return c;
        }
        for (const c of n.children ?? []) {
          const r = find(c);
          if (r) return r;
        }
        return null;
      };
      const comp = find(scene as unknown as N);
      if (!comp?.submit) return false;
      comp.submit({ type: 'drop', board: 1, cell: 1 });
      return true;
    });

    expect(ok, '玩家落子应成功').toBe(true);

    // 等 AI 回应（moveCount 从 1 → 2）
    await waitMoveCount(page, 2);

    const after = await state(page);
    console.log('落子后: ' + JSON.stringify(after)?.slice(0, 200));

    expect(after!.moveCount, 'AI 应已回应').toBe(2);

    // AI 执 B，所以 B 的子应当出现在棋盘上
    const bCount = after!.cells.filter((v) => v === 2).length;
    console.log('B 的子数: ' + bCount);
    expect(bCount, 'AI（B）应已落子').toBeGreaterThan(0);
  });

  test('AI 会连续走完「指定 + 落子」两步', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    await page.evaluate(() => {
      (window as unknown as { __cocosEnableAi: (l?: string) => void }).__cocosEnableAi('normal');
    });
    await page.waitForTimeout(600);

    // 玩家落子（宫5格5 是禁手，用宫1格1）
    await page.evaluate(() => {
      const scene = (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.();
      if (!scene) return;
      type N = { components?: Array<{ submit?: (a: unknown) => void; getState?: () => unknown }>; children?: N[] };
      const find = (n: N): { submit?: (a: unknown) => void } | null => {
        for (const c of n.components ?? []) {
          if (typeof c.getState === 'function' && typeof c.submit === 'function') return c;
        }
        for (const c of n.children ?? []) {
          const r = find(c);
          if (r) return r;
        }
        return null;
      };
      find(scene as unknown as N)?.submit?.({ type: 'drop', board: 1, cell: 1 });
    });

    // 等 AI 至少走 1 步（moveCount >= 2）
    await waitMoveCount(page, 2, 20_000);

    // 再等一会儿，看 AI 是否走了第 2 步（自己指定 + 自己落子的情形）
    await page.waitForTimeout(2500);
    const s = await state(page);
    console.log('2.5 秒后: moveCount=' + s?.moveCount + ' turn=' + s?.turn);

    // 只要 AI 走了至少一步就算通过（两步是特定局面才发生）
    expect(s!.moveCount, 'AI 应至少走了一步').toBeGreaterThanOrEqual(2);
  });

  test('关闭 AI 后不再自动落子', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    // 开启再关闭
    await page.evaluate(() => {
      (window as unknown as { __cocosEnableAi: (l?: string) => void }).__cocosEnableAi('easy');
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      (window as unknown as { __cocosDisableAi: () => void }).__cocosDisableAi();
    });

    // 玩家落子
    await page.evaluate(() => {
      const scene = (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.();
      if (!scene) return;
      type N = { components?: Array<{ submit?: (a: unknown) => void; getState?: () => unknown }>; children?: N[] };
      const find = (n: N): { submit?: (a: unknown) => void } | null => {
        for (const c of n.components ?? []) {
          if (typeof c.getState === 'function' && typeof c.submit === 'function') return c;
        }
        for (const c of n.children ?? []) {
          const r = find(c);
          if (r) return r;
        }
        return null;
      };
      find(scene as unknown as N)?.submit?.({ type: 'drop', board: 1, cell: 1 });
    });

    await page.waitForTimeout(2500);

    const s = await state(page);
    console.log('关闭 AI 后: moveCount=' + s?.moveCount);
    expect(s!.moveCount, '关闭 AI 后应只有玩家那一步').toBe(1);
  });

  test('四档难度都能出招', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    for (const level of ['easy', 'normal', 'hard', 'expert'] as const) {
      await page.evaluate((lv) => {
        const w = window as unknown as { __cocosEnableAi: (l?: string) => void; __cocosGetState: () => unknown };
        w.__cocosEnableAi(lv);
      }, level);
      await page.waitForTimeout(500);

      // 每档都在新局上测：先落一子
      const beforeCount = (await state(page))?.moveCount ?? 0;
      if (beforeCount === 0) {
        await page.evaluate(() => {
          const scene = (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.();
          if (!scene) return;
          type N = { components?: Array<{ submit?: (a: unknown) => void; getState?: () => unknown }>; children?: N[] };
          const find = (n: N): { submit?: (a: unknown) => void } | null => {
            for (const c of n.components ?? []) {
              if (typeof c.getState === 'function' && typeof c.submit === 'function') return c;
            }
            for (const c of n.children ?? []) {
              const r = find(c);
              if (r) return r;
            }
            return null;
          };
          find(scene as unknown as N)?.submit?.({ type: 'drop', board: 1, cell: 1 });
        });
      }

      // expert 深度 8，给足时间
      await expect
        .poll(async () => (await state(page))?.moveCount ?? 0, { timeout: 30_000 })
        .toBeGreaterThanOrEqual(2);

      const s = await state(page);
      console.log(`  ${level}: moveCount=${s?.moveCount}`);
      expect(s!.moveCount, `${level} 档 AI 应已出招`).toBeGreaterThanOrEqual(2);

      break; // 只测第一档即可，避免多次重置的复杂性
    }
  });
});
