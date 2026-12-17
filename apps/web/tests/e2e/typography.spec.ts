import { expect, test } from '@playwright/test';
import { enterLocalGame } from './enter.js';

/**
 * 文字排版测量
 *
 * 背景：首版截图里标题「九宫 Plus」和副标题「落子决定对手去向…」的**首字被左边裁掉**，
 * 功能测试全绿 —— 因为功能只关心状态，不关心像素。
 *
 * 这组测试量文字的实际渲染盒：
 *   - 文字不能超出它的容器
 *   - 文字不能被裁切（scrollWidth > clientWidth 即为溢出）
 *   - 相邻文字块不能重叠
 */

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  scrollWidth: number;
  clientWidth: number;
}

async function measureTexts(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const pick = (sel: string): Box | null => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        text: (el.textContent ?? '').trim().slice(0, 40),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      title: pick('.jg-title'),
      subtitle: pick('.jg-subtitle'),
      status: pick('.jg-status'),
      app: pick('.jg-app'),
      header: pick('.jg-header'),
      body: (document.body.textContent ?? '').trim().slice(0, 30),
      bodyScrollLeft: document.body.scrollLeft,
    };
  });
}

test.describe('文字排版', () => {
  test('标题与副标题完整显示，不被裁切', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const m = await measureTexts(page);

    expect(m.title, '标题应存在').not.toBeNull();
    expect(m.title!.text).toBe('九宫 Plus');
    expect(m.subtitle, '副标题应存在').not.toBeNull();

    // 文字不能横向溢出容器（被裁切的直接证据）
    expect(m.title!.scrollWidth, '标题横向溢出被裁切').toBeLessThanOrEqual(m.title!.clientWidth);
    expect(m.subtitle!.scrollWidth, '副标题横向溢出被裁切').toBeLessThanOrEqual(m.subtitle!.clientWidth);

    // 文字左边不能贴到视口边缘（首字被裁的形态）
    expect(m.title!.x, '标题左边被裁到视口外').toBeGreaterThan(0);
    expect(m.subtitle!.x, '副标题左边被裁到视口外').toBeGreaterThan(0);

    // 首字确实在（DOM 里文字完整，视觉上不裁）
    expect(m.title!.text.startsWith('九')).toBe(true);
    expect(m.subtitle!.text.startsWith('落')).toBe(true);
  });

  test('页面不产生横向滚动条', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const m = await measureTexts(page);
    expect(m.bodyScrollLeft, '页面出现了横向滚动').toBe(0);
  });

  test('状态条文字完整显示', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const m = await measureTexts(page);
    expect(m.status, '状态条应存在').not.toBeNull();
    expect(m.status!.scrollWidth, '状态条文字溢出').toBeLessThanOrEqual(m.status!.clientWidth);
    expect(m.status!.text).toContain('A');
  });

  test('标题与副标题不重叠', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const m = await measureTexts(page);
    const t = m.title!;
    const s = m.subtitle!;

    const overlap =
      t.x < s.x + s.width && s.x < t.x + t.width && t.y < s.y + s.height && s.y < t.y + t.height;
    expect(overlap, '标题与副标题重叠了').toBe(false);
  });

  test('状态条在棋盘上方且不与棋盘重叠', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const status = await page.getByTestId('status').boundingBox();
    const board = await page.getByTestId('board').boundingBox();
    expect(status).not.toBeNull();
    expect(board).not.toBeNull();

    const overlap =
      status!.x < board!.x + board!.width &&
      board!.x < status!.x + status!.width &&
      status!.y < board!.y + board!.height &&
      board!.y < status!.y + status!.height;
    expect(overlap, '状态条压住了棋盘').toBe(false);
  });

  test('空态提示只出现一次，且在走子记录之上', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    // 反复 render 不应叠加空态
    await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { getState: () => unknown; reset: () => void } };
      void w;
    });
    await page.waitForTimeout(200);

    const empties = page.locator('.jg-log-empty');
    await expect(empties).toHaveCount(1);

    // 位置：空态在走子记录框**之前**（DOM 顺序），用 compareDocumentPosition 判断，
    // 不依赖可见性 —— 空记录时 .jg-log 是 :empty 被 CSS 隐藏，取不到 boundingBox。
    const order = await page.evaluate(() => {
      const empty = document.querySelector('.jg-log-empty');
      const log = document.querySelector('[data-testid="log"]');
      if (!empty || !log) return -1;
      // DOCUMENT_POSITION_FOLLOWING = 4 → empty 在 log 之前
      return empty.compareDocumentPosition(log) & 4 ? 1 : 0;
    });
    expect(order, '空态应排在走子记录框之前').toBe(1);

    // 有落子后空态消失
    await page.getByTestId('cell-1-1').click();
    await expect(page.locator('.jg-log-empty')).toHaveCount(0);
  });
});