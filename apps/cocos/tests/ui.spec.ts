import { test, expect, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { readFileSync } from 'node:fs';

/**
 * Cocos UI 可见性验收
 *
 * ## 为什么需要这个文件
 *
 * 之前的 build/net/ai 测试**全部通过，但联机面板在屏幕上根本看不见**。
 * 原因是那些测试通过 `__cocosConnect` 这类调试接口操作，
 * 完全绕过了 UI —— 节点树正常、activeInHierarchy 正常、接口能调，
 * 但玩家看不到、点不到任何东西。
 *
 * 这个文件补的是「**画面上真的有东西**」这一层：
 *   1. 从截图里数像素，确认面板背景色、按钮蓝色真的出现在屏幕上
 *   2. 量关键元素是否落在可视区内、有没有互相重叠
 *   3. 用真实鼠标点击连接按钮（不调调试接口）
 *
 * ## 判据为什么用像素而不是节点
 *
 * 节点存在 ≠ 渲染出来。本轮实测：GameRoot 挂在 Scene 根而不是 Canvas 下时，
 * 节点树一切正常（active: true, activeInHierarchy: true, 组件齐全），
 * 但那个节点根本不在 Canvas 的渲染树里，屏幕上什么都没有。
 * 只有量像素才能发现。
 */

const PANEL_BG = [252, 250, 246] as const;   // COL.panelBg
const BTN_BLUE = [61, 126, 184] as const;    // COL.btnPrimary
const PAGE_BG = [244, 241, 234] as const;    // Camera clearColor

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      Boolean(
        (window as unknown as { cc?: { director?: { getScene?: () => unknown } } }).cc?.director?.getScene?.(),
      ),
    { timeout: 45_000 },
  );
  // 等组件 start() 与首帧渲染
  await page.waitForTimeout(3000);
}

interface PixelStats {
  size: { w: number; h: number };
  btnBlue: number;
  btnBox: { x0: number; y0: number; x1: number; y1: number } | null;
  panelBg: number;
  pageBg: number;
  content: { x0: number; y0: number; x1: number; y1: number } | null;
}

/** 从截图统计各类像素 */
function analyze(file: string): PixelStats {
  const png = PNG.sync.read(readFileSync(file));
  const { width, height, data } = png;

  const near = (i: number, c: readonly [number, number, number], tol: number): boolean =>
    Math.abs(data[i]! - c[0]) <= tol &&
    Math.abs(data[i + 1]! - c[1]) <= tol &&
    Math.abs(data[i + 2]! - c[2]) <= tol;

  let btnBlue = 0;
  let panelBg = 0;
  let pageBg = 0;
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  let bx0 = width, by0 = height, bx1 = 0, by1 = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;

      if (near(i, BTN_BLUE, 40)) {
        btnBlue++;
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
      }
      if (near(i, PANEL_BG, 4)) panelBg++;
      if (near(i, PAGE_BG, 4)) pageBg++;

      if (!near(i, PAGE_BG, 8)) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }

  return {
    size: { w: width, h: height },
    btnBlue,
    btnBox: btnBlue > 0 ? { x0: bx0, y0: by0, x1: bx1, y1: by1 } : null,
    panelBg,
    pageBg,
    content: x1 >= x0 ? { x0, y0, x1, y1 } : null,
  };
}

test.describe('Cocos UI 真的画出来了', () => {
  test('联机面板可见（像素级）', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    const shot = 'screenshots/ui-panel.png';
    await page.screenshot({ path: shot });
    const s = analyze(shot);

    console.log('PIXELS=' + JSON.stringify(s));

    // 1. 连接按钮必须真的出现（蓝色像素足够多）
    expect(s.btnBlue, '连接按钮应有明显的蓝色像素').toBeGreaterThan(1000);

    // 2. 按钮要落在可视区内
    expect(s.btnBox, '按钮应有包围盒').not.toBeNull();
    expect(s.btnBox!.x0, '按钮左边不越界').toBeGreaterThanOrEqual(0);
    expect(s.btnBox!.x1, '按钮右边不越界').toBeLessThan(s.size.w);
    expect(s.btnBox!.y0, '按钮上边不越界').toBeGreaterThanOrEqual(0);
    expect(s.btnBox!.y1, '按钮下边不越界').toBeLessThan(s.size.h);

    // 3. 按钮宽度合理（130 逻辑像素 × 缩放，约 90~140）
    const btnW = s.btnBox!.x1 - s.btnBox!.x0;
    expect(btnW, `按钮宽度 ${btnW} 应在 80~160 之间`).toBeGreaterThan(80);
    expect(btnW).toBeLessThan(160);

    // 4. 面板背景面积足够（700×200 × 缩放² ≈ 62000 像素量级）
    expect(s.panelBg, '面板背景应占足够面积').toBeGreaterThan(10_000);

    // 5. 内容不能溢出画布
    expect(s.content, '应有内容').not.toBeNull();
    expect(s.content!.x0, '内容左边不越界').toBeGreaterThanOrEqual(0);
    expect(s.content!.x1, '内容右边不越界').toBeLessThanOrEqual(s.size.w);
    expect(s.content!.y0, '内容上边不越界').toBeGreaterThanOrEqual(0);
    expect(s.content!.y1, '内容下边不越界').toBeLessThanOrEqual(s.size.h);
  });

  test('面板与棋盘不重叠（按可见像素判定）', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    const shot = 'screenshots/ui-layout.png';
    await page.screenshot({ path: shot });

    const png = PNG.sync.read(readFileSync(shot));
    const { width, height, data } = png;

    /*
     * 用「按钮蓝色」定位面板，用「深色文字像素」定位棋盘。
     *
     * ⚠️ 不要用面板背景色 / 棋盘宫线色 —— 两者都接近 (250,248,244)，
     * 与页面背景 (244,241,234) 差异太小，实测会整屏命中，判定失效。
     * 按钮蓝 (61,126,184) 是画面里唯一的饱和色，最可靠。
     */
    const near = (i: number, c: readonly [number, number, number], tol: number): boolean =>
      Math.abs(data[i]! - c[0]) <= tol &&
      Math.abs(data[i + 1]! - c[1]) <= tol &&
      Math.abs(data[i + 2]! - c[2]) <= tol;

    const BTN = [61, 126, 184] as const;

    // 按钮的纵向范围 → 面板下半部分
    let btnTop = -1;
    let btnBottom = -1;
    const btnRows: number[] = [];
    for (let y = 0; y < height; y++) {
      let cnt = 0;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (near(i, BTN, 40)) cnt++;
      }
      if (cnt > 20) {
        btnRows.push(y);
        if (btnTop < 0) btnTop = y;
        btnBottom = y;
      }
    }

    expect(btnTop, '连接按钮应可见').toBeGreaterThanOrEqual(0);

    // 棋盘区域：按钮下方、有大量「深色像素」（宫框线 + 宫号）的连续区间
    // 宫框线是 lineSoft (185,177,164)，容差放宽到 20 以免受抗锯齿影响
    const GRID = [185, 177, 164] as const;
    let gridTop = -1;
    for (let y = btnBottom + 10; y < height; y++) {
      let cnt = 0;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (near(i, GRID, 22)) cnt++;
      }
      if (cnt > 30) {
        gridTop = y;
        break;
      }
    }

    console.log(`BTN=${btnTop}..${btnBottom}, GRID_TOP=${gridTop}`);

    expect(btnTop, '按钮顶部应有边距').toBeGreaterThanOrEqual(4);
    expect(gridTop, '按钮下方应能找到棋盘框线').toBeGreaterThan(0);

    // 面板（以按钮为代表）整体在棋盘之上
    const gap = gridTop - btnBottom;
    console.log(`面板与棋盘间隙: ${gap}px`);
    expect(gap, `按钮底 ${btnBottom} 与棋盘顶 ${gridTop} 之间应有间隙`).toBeGreaterThan(0);
  });

  test('用真实鼠标点击「连接」按钮能改变状态', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 });
    await ready(page);

    // 先截一张，拿到按钮的屏幕位置
    const shot = 'screenshots/ui-before-click.png';
    await page.screenshot({ path: shot });
    const s = analyze(shot);
    expect(s.btnBox, '找不到连接按钮').not.toBeNull();

    const cx = (s.btnBox!.x0 + s.btnBox!.x1) / 2;
    const cy = (s.btnBox!.y0 + s.btnBox!.y1) / 2;

    console.log(`点击按钮中心 (${Math.round(cx)}, ${Math.round(cy)})`);

    // 不用调试接口，真实点击
    await page.mouse.click(cx, cy);
    await page.waitForTimeout(2500);

    await page.screenshot({ path: 'screenshots/ui-after-click.png' });

    // 状态文字应从「未连接」变成别的东西 —— 通过读 Label 内容验证
    const text = await page.evaluate(() => {
      const w = window as unknown as { cc?: { director?: { getScene?: () => unknown } } };
      const scene = w.cc?.director?.getScene?.() as unknown as { children?: unknown[] };
      if (!scene) return null;

      type N = { name?: string; children?: N[]; getComponent?: (n: string) => { string?: string } | null };

      const texts: string[] = [];
      const walk = (n: N, depth = 0): void => {
        if (depth > 8) return;
        const lbl = n.getComponent?.('cc.Label') as { string?: string } | null;
        if (lbl?.string) texts.push(lbl.string);
        for (const c of n.children ?? []) walk(c, depth + 1);
      };
      walk(scene as unknown as N);
      return texts;
    });

    console.log('LABELS=' + JSON.stringify(text));

    // 点过之后不该还停在「未连接」（会变成「连接中…」或「连接出错」）
    expect(text, '应有状态文字').toBeTruthy();
    expect(text!.includes('未连接'), '点击后状态应已改变').toBe(false);
  });
});
