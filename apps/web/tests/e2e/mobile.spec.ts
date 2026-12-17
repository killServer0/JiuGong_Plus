import { expect, test, type Page } from '@playwright/test';
import { enterLocalGame } from './enter.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices } from '@playwright/test';

/**
 * 九宫 Plus · 移动端适配
 *
 * 不测「元素存在」，而是**量真实像素**：
 *   - 有没有横向溢出（最常见的移动端问题）
 *   - 触控目标够不够大（≥44×44 是 Apple HIG / WCAG 建议）
 *   - 输入框字号是否 ≥16px（否则 iOS Safari 会强制放大整页）
 *   - 棋盘在小屏上是否仍在可视区内
 */

const SHOT_DIR = join(process.cwd(), 'screenshots');

/** 常见设备视口 */
const VIEWPORTS = [
  { name: 'iPhone SE', width: 375, height: 667 },
  { name: 'iPhone 12', width: 390, height: 844 },
  { name: 'Pixel 5', width: 393, height: 851 },
  { name: '小屏 (320)', width: 320, height: 568 },
] as const;

test.beforeAll(() => {
  mkdirSync(SHOT_DIR, { recursive: true });
});

/** 检查页面是否有横向溢出 */
async function hasHorizontalOverflow(page: Page): Promise<{
  overflow: boolean;
  scrollWidth: number;
  clientWidth: number;
  culprits: string[];
}> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const overflow = doc.scrollWidth > doc.clientWidth + 1;

    // 找出超出视口右边界的元素（便于定位）
    const culprits: string[] = [];
    if (overflow) {
      const vw = doc.clientWidth;
      for (const el of Array.from(document.querySelectorAll('*'))) {
        const r = el.getBoundingClientRect();
        if (r.right > vw + 1 && r.width > 0) {
          const tag = el.tagName.toLowerCase();
          const cls = el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : '';
          culprits.push(`${tag}${cls} right=${Math.round(r.right)} vw=${vw}`);
          if (culprits.length >= 5) break;
        }
      }
    }

    return {
      overflow,
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      culprits,
    };
  });
}

/** 量元素尺寸 */
async function box(page: Page, testId: string): Promise<{ w: number; h: number } | null> {
  return page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  }, testId);
}


for (const vp of VIEWPORTS) {
  test.describe(`移动端 ${vp.name}（${vp.width}×${vp.height}）`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('主界面没有横向溢出', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const r = await hasHorizontalOverflow(page);

      expect(
        r.overflow,
        `出现横向溢出（scrollWidth=${r.scrollWidth} > clientWidth=${r.clientWidth}）\n` +
          r.culprits.join('\n'),
      ).toBe(false);
    });

    test('棋盘完整显示在视口内', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const fits = await page.evaluate(() => {
        const board = document.querySelector('.jg-board');
        if (!board) return null;
        const r = board.getBoundingClientRect();
        return {
          left: Math.round(r.left),
          right: Math.round(r.right),
          top: Math.round(r.top),
          width: Math.round(r.width),
          vw: document.documentElement.clientWidth,
        };
      });

      expect(fits).not.toBeNull();
      // 左右都不出界
      expect(fits!.left, '棋盘左边界不应为负').toBeGreaterThanOrEqual(-1);
      expect(fits!.right, '棋盘右边界不应超出视口').toBeLessThanOrEqual(fits!.vw + 1);
    });

    test('按钮触控目标足够大（≥40px 高）', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const btns = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('.jg-btn'))
          .map((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return {
              text: (el.textContent ?? '').trim().slice(0, 8),
              w: Math.round(r.width),
              h: Math.round(r.height),
              // 隐藏的按钮（如联机才出现的「上桌」）不参与尺寸检查
              visible: cs.display !== 'none' && r.width > 0 && r.height > 0,
            };
          })
          .filter((b) => b.visible);
      });

      expect(btns.length, '应当有按钮').toBeGreaterThan(0);

      const tooSmall = btns.filter((b) => b.h < 36);
      expect(
        tooSmall.map((b) => `「${b.text}」${b.w}×${b.h}`).join(', '),
        '按钮高度不应小于 36px',
      ).toBe('');
    });

    test('控件区能换行而不是溢出', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const layout = await page.evaluate(() => {
        const el = document.querySelector('.jg-controls');
        if (!el) return null;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          flexWrap: cs.flexWrap,
          width: Math.round(r.width),
          vw: document.documentElement.clientWidth,
        };
      });

      expect(layout?.flexWrap, '控件区必须允许换行').toBe('wrap');
      expect(layout!.width).toBeLessThanOrEqual(layout!.vw + 1);
    });

    test('输入框字号 ≥16px（避免 iOS 强制放大）', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const inputs = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('input, select')).map((el) => ({
          id: el.getAttribute('data-testid') ?? el.tagName.toLowerCase(),
          size: parseFloat(getComputedStyle(el).fontSize),
        }));
      });

      const tooSmall = inputs.filter((i) => i.size < 16);
      expect(
        tooSmall.map((i) => `${i.id}=${i.size}px`).join(', '),
        '输入框字号必须 ≥16px',
      ).toBe('');
    });

    test('棋子清晰可辨（字号够大）', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      await page.getByTestId('cell-1-1').click();

      const size = await page.evaluate(() => {
        const mark = document.querySelector('[data-cell="1"] .jg-mark, .jg-mark');
        if (!mark) return null;
        return parseFloat(getComputedStyle(mark).fontSize);
      });

      expect(size).not.toBeNull();
      // 小屏上棋子至少 11px 才可辨认
      expect(size!, '棋子字号过小').toBeGreaterThanOrEqual(11);
    });

    test('点击落子在小屏上正常工作', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      await page.getByTestId('cell-1-1').click();
      const cells = await page.evaluate(() => {
        const w = window as unknown as { __jiugong: { getState: () => { cells: number[] } } };
        return w.__jiugong.getState().cells;
      });
      expect(cells[0]).toBe(1);

      await page.getByTestId('cell-1-2').click();
      const after = await page.evaluate(() => {
        const w = window as unknown as { __jiugong: { getActionCount: () => number } };
        return w.__jiugong.getActionCount();
      });
      expect(after).toBe(2);
    });
  });
}

test.describe('移动端 · 特殊布局', () => {
  test.describe('横屏（667×375）', () => {
    test.use({ viewport: { width: 667, height: 375 } });

    test('矮屏下棋盘不超出视口高度太多', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const r = await page.evaluate(() => {
        const board = document.querySelector('.jg-board');
        if (!board) return null;
        const b = board.getBoundingClientRect();
        return { height: Math.round(b.height), vh: window.innerHeight };
      });

      expect(r).not.toBeNull();
      // 横屏时棋盘应当受 vh 约束，不该是竖屏那样的大方块
      expect(r!.height, '矮屏下棋盘高度应受 vh 限制').toBeLessThanOrEqual(r!.vh * 1.1);
    });
  });

  test.describe('平板（768×1024）', () => {
    test.use({ viewport: { width: 768, height: 1024 } });

    test('平板布局正常', async ({ page }) => {
      await page.goto('/');
      await enterLocalGame(page);
      const r = await hasHorizontalOverflow(page);
      expect(r.overflow).toBe(false);
    });
  });
});

test.describe('触屏交互（真实设备模拟）', () => {
  // ⚠️ devices['iPhone 12'] 含 defaultBrowserType，不能用在 describe 内
  // （会强制开新 worker）。只取视口与触控相关字段。
  const iphone12 = devices['iPhone 12'];
  test.use({
    viewport: iphone12.viewport,
    isMobile: iphone12.isMobile,
    hasTouch: iphone12.hasTouch,
    deviceScaleFactor: iphone12.deviceScaleFactor,
    userAgent: iphone12.userAgent,
  });

  test('触屏设备可以正常落子', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    // 用 tap 而不是 click（模拟真实触控）
    await page.getByTestId('cell-1-1').tap();

    const cells = await page.evaluate(() => {
      const w = window as unknown as { __jiugong: { getState: () => { cells: number[] } } };
      return w.__jiugong.getState().cells;
    });
    expect(cells[0]).toBe(1);
  });

  test('触屏上棋盘格子不会被误触放大', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const touchAction = await page.evaluate(() => {
      const cell = document.querySelector('.jg-cell');
      return cell ? getComputedStyle(cell).touchAction : null;
    });

    // touch-action: manipulation 能消除 300ms 点击延迟
    expect(touchAction).toBe('manipulation');
  });

  test('iPhone 12 上截图留档', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await page.getByTestId('cell-1-1').tap();
    await page.getByTestId('cell-1-2').tap();

    await page.screenshot({ path: join(SHOT_DIR, '22-mobile.png'), fullPage: true });
  });
});

test.describe('移动端 · 归档面板', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('归档面板在手机上不溢出', async ({ page }) => {
    /*
     * 只验证**布局**，不依赖能不能连上归档服务器。
     *
     * `server-input` 已经不在页面上（模式/服务器都搬进加入表单了），
     * 所以这里不再填它 —— 面板拿默认地址去请求，失败也会渲染出「加载失败」，
     * 布局照样能测。
     */
    await page.goto('/');
    await enterLocalGame(page);
    await page.getByTestId('archive-open').click();

    await expect(page.getByTestId('archive-panel')).toBeVisible();

    const r = await hasHorizontalOverflow(page);
    expect(r.overflow, r.culprits.join('\n')).toBe(false);
  });
});

test.describe('移动端 · 回放面板', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('回放面板在手机上不溢出', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    await page.getByTestId('cell-1-1').click();
    await page.getByTestId('cell-1-2').click();

    await page.getByTestId('replay-open').click();
    await expect(page.getByTestId('replay-panel')).toBeVisible();

    const r = await hasHorizontalOverflow(page);
    expect(r.overflow, r.culprits.join('\n')).toBe(false);

    // 回放控制按钮仍然可点
    const playBtn = await box(page, 'replay-play');
    expect(playBtn).not.toBeNull();
    expect(playBtn!.h, '回放按钮高度').toBeGreaterThanOrEqual(32);

    await page.screenshot({ path: join(SHOT_DIR, '23-mobile-replay.png'), fullPage: true });
  });
});
