import { expect, test } from '@playwright/test';
import { enterLocalGame } from './enter.js';

/**
 * 棋盘几何断言
 *
 * 这组测试专门拦住「界面画错但功能测试照样通过」的情况。
 * 背景：首版棋盘只占了容器左上角 1/9，且宫 1 画在左上角（与 R1.3 相反），
 * 而功能测试全绿 —— 因为功能只关心状态，没关心像素位置。
 *
 * 断言基于 R1.3 / R1.4：
 *   - 宫 1 在**左下**、宫 9 在**右上**
 *   - 宫内格 1 在**左下**、格 9 在**右上**
 *   - 9 个宫铺满棋盘容器（不缩在角落）
 *   - 宫号标签不与任何格子重叠
 */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 浏览器返回的是 width/height，这里统一成 w/h */
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function toRect(b: Box): Rect {
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

async function measure(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const board = document.querySelector('[data-testid="board"]') as HTMLElement;
    const br = board.getBoundingClientRect();

    const subs: Array<{
      board: string;
      rect: { x: number; y: number; width: number; height: number };
      label: { x: number; y: number; width: number; height: number };
      cells: Array<{ testid: string; x: number; y: number; width: number; height: number }>;
    }> = [];

    for (const el of Array.from(document.querySelectorAll('.jg-sub'))) {
      const r = el.getBoundingClientRect();
      const labelEl = el.querySelector('.jg-sub-label') as HTMLElement;
      const lr = labelEl.getBoundingClientRect();
      subs.push({
        board: el.getAttribute('data-board') ?? '',
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        label: { x: lr.x, y: lr.y, width: lr.width, height: lr.height },
        cells: Array.from(el.querySelectorAll('.jg-cell')).map((c) => {
          const cr = c.getBoundingClientRect();
          return {
            testid: c.getAttribute('data-testid') ?? '',
            x: cr.x,
            y: cr.y,
            width: cr.width,
            height: cr.height,
          };
        }),
      });
    }

    return { board: { x: br.x, y: br.y, width: br.width, height: br.height }, subs };
  });
}

/** 两个矩形是否重叠（留 1px 容差，避免浮点误差误报） */
function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w - 1 &&
    b.x < a.x + a.w - 1 &&
    a.y < b.y + b.h - 1 &&
    b.y < a.y + a.h - 1
  );
}

test.describe('棋盘几何', () => {
  test('宫 1 在左下、宫 9 在右上（R1.3）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const { subs } = await measure(page);
    const byBoard = new Map(subs.map((s) => [s.board, s]));

    const b1 = byBoard.get('1')!;
    const b9 = byBoard.get('9')!;

    // 宫 1 的 y 应大于宫 9（更靠下）
    expect(b1.rect.y, '宫 1 应在下方').toBeGreaterThan(b9.rect.y);
    // 宫 1 的 x 应小于宫 9（更靠左）
    expect(b1.rect.x, '宫 1 应在左方').toBeLessThan(b9.rect.x);
  });

  test('宫内格 1 在左下、格 9 在右上（R1.4）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const { subs } = await measure(page);
    const board1 = subs.find((s) => s.board === '1')!;

    const cell1 = board1.cells.find((c) => c.testid === 'cell-1-1')!;
    const cell9 = board1.cells.find((c) => c.testid === 'cell-1-9')!;

    expect(cell1.y, '格 1 应更靠下').toBeGreaterThan(cell9.y);
    expect(cell1.x, '格 1 应更靠左').toBeLessThan(cell9.x);
  });

  test('9 个宫铺满棋盘容器，不缩在角落', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const { board, subs } = await measure(page);

    expect(subs.length).toBe(9);

    // 每个宫的面积应约为容器的 1/9
    const areaRatio = (subs[0]!.rect.width * subs[0]!.rect.height) / (board.width * board.height);
    expect(areaRatio, `单个宫应占容器约 1/9，实际 ${areaRatio.toFixed(3)}`).toBeGreaterThan(0.07);
    expect(areaRatio).toBeLessThan(0.13);

    // 宫的并集应覆盖容器大部分
    const minX = Math.min(...subs.map((s) => s.rect.x));
    const maxX = Math.max(...subs.map((s) => s.rect.x + s.rect.width));
    const minY = Math.min(...subs.map((s) => s.rect.y));
    const maxY = Math.max(...subs.map((s) => s.rect.y + s.rect.height));

    expect(minX - board.x, '左侧不应留大片空白').toBeLessThan(board.width * 0.12);
    expect(board.x + board.width - maxX, '右侧不应留大片空白').toBeLessThan(board.width * 0.12);
    expect(minY - board.y, '上方不应留大片空白').toBeLessThan(board.height * 0.12);
    expect(board.y + board.height - maxY, '下方不应留大片空白').toBeLessThan(board.height * 0.12);
  });

  test('宫号标签不与任何格子重叠', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const { subs } = await measure(page);

    for (const sub of subs) {
      for (const cell of sub.cells) {
        expect(
          overlaps(toRect(sub.label), toRect(cell)),
          `宫 ${sub.board} 的编号标签压住了格子 ${cell.testid}`,
        ).toBe(false);
      }
    }
  });

  test('格子之间不重叠', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const { subs } = await measure(page);

    for (const sub of subs) {
      for (let i = 0; i < sub.cells.length; i++) {
        for (let j = i + 1; j < sub.cells.length; j++) {
          expect(
            overlaps(toRect(sub.cells[i]!), toRect(sub.cells[j]!)),
            `宫 ${sub.board} 的格子 ${sub.cells[i]!.testid} 与 ${sub.cells[j]!.testid} 重叠`,
          ).toBe(false);
        }
      }
    }
  });

  test('不同宫的格子不重叠（宫与宫不能互相遮挡）', async ({ page }) => {
    await page.goto('/');
    await enterLocalGame(page);
    const { subs } = await measure(page);

    const all: Array<{ testid: string } & Box> = [];
    for (const sub of subs) for (const c of sub.cells) all.push(c);

    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        expect(
          overlaps(toRect(all[i]!), toRect(all[j]!)),
          `格子 ${all[i]!.testid} 与 ${all[j]!.testid} 重叠 —— 宫之间互相遮挡了`,
        ).toBe(false);
      }
    }
  });
});
