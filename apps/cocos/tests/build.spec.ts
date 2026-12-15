import { test, expect } from '@playwright/test';

/**
 * Cocos 构建产物验收（完整版）
 *
 * 验证移植是否成功，必须看到：
 *   1. 引擎启动、场景加载
 *   2. 棋盘渲染（9 个宫）
 *   3. **点击能落子**（与 rules-core 真正联通）
 *   4. 无致命错误
 *
 * ⚠️ 只验证「构建成功」是不够的 —— 产物可能是白屏或卡在启动画面。
 */

const BUILD_URL = 'http://127.0.0.1:5300';

/** 收集页面上的错误 */
function watch(page: import('@playwright/test').Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    // Cocos 的 GPU 性能提示不算错误
    if (m.type() === 'error' && !/GL Driver Message|GPU stall/.test(t)) {
      errors.push(`[console.error] ${t}`);
    }
  });
  return errors;
}

/** 等引擎与场景就绪 */
async function waitReady(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        cc?: { director?: { getScene?: () => { name?: string } | null } };
      };
      const s = w.cc?.director?.getScene?.();
      return Boolean(s);
    },
    { timeout: 45_000 },
  );
  // 等组件 start() 建完棋盘
  await page.waitForTimeout(2500);
}

/** 读场景节点树 */
async function sceneNodes(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() => {
    const w = window as unknown as {
      cc?: { director?: { getScene?: () => unknown } };
    };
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
}

/** 通过组件 API 读局面（若组件暴露） */
async function readState(page: import('@playwright/test').Page): Promise<unknown> {
  return page.evaluate(() => {
    const w = window as unknown as {
      cc?: {
        director?: {
          getScene?: () => {
            children?: Array<{
              children?: Array<{ getComponent?: (n: string) => unknown }>;
            }>;
          } | null;
        };
      };
    };
    const scene = w.cc?.director?.getScene?.();
    if (!scene) return null;

    // 递归找 JiugongBoard 组件
    type Node = {
      name?: string;
      children?: Node[];
      components?: Array<{ getState?: () => unknown }>;
      getComponents?: (n: string) => unknown[];
    };
    const find = (n: Node): { getState?: () => unknown } | null => {
      for (const c of n.components ?? []) {
        if (typeof c.getState === 'function') return c;
      }
      for (const c of n.children ?? []) {
        const r = find(c);
        if (r) return r;
      }
      return null;
    };

    const comp = find(scene as unknown as Node);
    if (!comp || typeof comp.getState !== 'function') return null;
    return comp.getState();
  });
}

test.describe('Cocos 移植验收', () => {
  test('页面加载，无致命错误', async ({ page }) => {
    const errors = watch(page);
    await page.goto(BUILD_URL, { waitUntil: 'networkidle', timeout: 60_000 });

    const canvas = page.locator('#GameCanvas');
    await expect(canvas).toBeVisible({ timeout: 30_000 });

    const box = await canvas.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(100);

    const fatal = errors.filter((e) => /Failed to|Uncaught|TypeError|corrupted/i.test(e));
    expect(fatal, `致命错误:\n${fatal.join('\n')}`).toEqual([]);
  });

  test('场景加载且组件挂载成功', async ({ page }) => {
    await page.goto(BUILD_URL, { waitUntil: 'networkidle', timeout: 60_000 });
    await waitReady(page);

    const nodes = await sceneNodes(page);
    console.log(`  节点数: ${nodes.length}`);
    console.log(`  节点: ${nodes.slice(0, 30).join(', ')}`);

    expect(nodes.length, '场景应有节点').toBeGreaterThan(0);
    // 组件自建的结构
    expect(nodes, '应有 Canvas').toContain('Canvas');
    expect(nodes, '应有 9 个宫').toContain('Board-1');
    expect(nodes, '应有宫 9').toContain('Board-9');
    expect(nodes, '应有状态条').toContain('Status');
  });

  test('棋盘渲染出 9 个宫与 81 个格子', async ({ page }) => {
    await page.goto(BUILD_URL, { waitUntil: 'networkidle', timeout: 60_000 });
    await waitReady(page);

    const info = await page.evaluate(() => {
      const w = window as unknown as {
        cc?: { director?: { getScene?: () => unknown } };
      };
      const scene = w.cc?.director?.getScene?.();
      if (!scene) return { boards: 0, marks: 0 };

      type N = { name?: string; children?: N[] };
      let boards = 0;
      let marks = 0;
      const walk = (n: N): void => {
        const name = n?.name ?? '';
        if (/^Board-\d$/.test(name)) boards++;
        if (/^M-\d$/.test(name)) marks++;
        for (const c of n?.children ?? []) walk(c);
      };
      walk(scene as N);
      return { boards, marks };
    });

    console.log('  宫数: ' + info.boards + ', 棋子数: ' + info.marks);
    expect(info.boards, '应有 9 个宫').toBe(9);
    expect(info.marks, '开局应无棋子').toBe(0);
  });

  test('点击棋盘能落子（内核联通）', async ({ page }) => {
    const errors = watch(page);
    await page.goto(BUILD_URL, { waitUntil: 'networkidle', timeout: 60_000 });
    await waitReady(page);

    // 初始状态
    const before = await readState(page);
    console.log('  初始状态: ' + JSON.stringify(before)?.slice(0, 200));
    expect(before, '组件应暴露 getState()').not.toBeNull();

    // 点击棋盘中央偏左下（宫 1 大致位置）
    const canvas = page.locator('#GameCanvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('no canvas box');

    // 棋盘在画布中央，宫 1 在左下
    // 画布坐标系：左上为原点
    const cx = box.x + box.width * 0.32;
    const cy = box.y + box.height * 0.72;
    await page.mouse.click(cx, cy);
    await page.waitForTimeout(800);

    const after = await readState(page);
    console.log('  点击后: ' + JSON.stringify(after)?.slice(0, 300));

    // 状态应当变化（moveCount 或 cells）
    const b = before as { moveCount?: number; cells?: number[] } | null;
    const a = after as { moveCount?: number; cells?: number[] } | null;
    const changed =
      (a?.moveCount ?? 0) > (b?.moveCount ?? 0) ||
      JSON.stringify(a?.cells) !== JSON.stringify(b?.cells);

    expect(changed, '点击后局面应变化（说明内核被调用）').toBe(true);

    const fatal = errors.filter((e) => /Failed to|Uncaught|TypeError/i.test(e));
    expect(fatal, `致命错误:\n${fatal.join('\n')}`).toEqual([]);
  });

  test('截图留档', async ({ page }) => {
    await page.goto(BUILD_URL, { waitUntil: 'networkidle', timeout: 60_000 });
    await waitReady(page);

    // 先落一子，让截图能看到棋子
    const canvas = page.locator('#GameCanvas');
    const box = await canvas.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.32, box.y + box.height * 0.72);
      await page.waitForTimeout(600);
    }

    await page.screenshot({ path: 'screenshots/cocos-build.png' });
  });
});
