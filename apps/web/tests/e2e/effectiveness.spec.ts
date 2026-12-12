import { expect, test } from '@playwright/test';

/**
 * 测试有效性验证：把 bug 放回去，检查必须报错
 *
 * prove-it 的要求：「从来没报过错的检查，等于没加。」
 * 这组测试故意把已知 bug 注入回去，确认几何与排版检查能抓住它们。
 *
 * 已知 bug 清单（都是本轮实际犯过并修掉的）：
 *   B1  宫 1 画在右上（DOM 顺序写成了简单倒序）
 *   B2  宫内格 1 画在左上（没做上下翻转）
 *   B3  宫之间互相遮挡（列起点用了 1/2/3 而不是 1/4/7）
 *   B4  标题左边被裁（容器负边距）
 *   B5  编号标签压住格子
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const APP = resolve(import.meta.dirname, '..', '..', 'src');
const VIEW = join(APP, 'view.ts');
const CSS = join(APP, 'style.css');

/**
 * 统一行尾为 LF 后再做字符串匹配。
 *
 * Windows 检出时文本是 CRLF，多行 find 串匹配不到，
 * 注入的 bug 实际没有应用，检查"通过"纯属假象。
 */
const toLF = (s: string): string => s.replace(/\r\n/g, '\n');

const ORIGINAL_VIEW = toLF(readFileSync(VIEW, 'utf8'));
const ORIGINAL_CSS = toLF(readFileSync(CSS, 'utf8'));

/** 注入 bug → 跑检查 → 期望报错 → 还原 */
async function expectCaught(
  page: import('@playwright/test').Page,
  apply: () => void,
  restore: () => void,
  what: string,
): Promise<void> {
  apply();
  try {
    await page.goto('/');
    await page.waitForTimeout(150);

    // 重新执行几何与排版检查
    const subs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.jg-sub')).map((el) => {
        const r = el.getBoundingClientRect();
        const l = (el.querySelector('.jg-sub-label') as HTMLElement).getBoundingClientRect();
        return {
          board: el.getAttribute('data-board') ?? '',
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          label: { x: l.x, y: l.y, w: l.width, h: l.height },
          cells: Array.from(el.querySelectorAll('.jg-cell')).map((c) => {
            const cr = c.getBoundingClientRect();
            return {
              testid: c.getAttribute('data-testid') ?? '',
              x: cr.x,
              y: cr.y,
              w: cr.width,
              h: cr.height,
            };
          }),
        };
      }),
    );

    const byBoard = new Map(subs.map((s) => [s.board, s]));
    const b1 = byBoard.get('1')!;
    const b9 = byBoard.get('9')!;
    const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
      a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;

    const problems: string[] = [];

    // B1 宫 1 应在左下
    if (!(b1.y > b9.y)) problems.push('宫 1 不在下方');
    if (!(b1.x < b9.x)) problems.push('宫 1 不在左方');

    // B2 宫内格 1 应在左下
    const c1 = b1.cells.find((c) => c.testid === 'cell-1-1')!;
    const c9 = b1.cells.find((c) => c.testid === 'cell-1-9')!;
    if (!(c1.y > c9.y)) problems.push('格 1 不在下方');
    if (!(c1.x < c9.x)) problems.push('格 1 不在左方');

    // B3 宫之间不能互相遮挡
    const all = subs.flatMap((s) => s.cells);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        if (overlap(all[i]!, all[j]!)) {
          problems.push(`格子 ${all[i]!.testid} 与 ${all[j]!.testid} 重叠`);
          i = all.length;
          break;
        }
      }
    }

    // B5 标签不能压住格子
    for (const s of subs) {
      for (const c of s.cells) {
        if (overlap(s.label, c)) {
          problems.push(`宫 ${s.board} 标签压住 ${c.testid}`);
          break;
        }
      }
    }

    // B4 标题左边不能出界
    const title = await page.evaluate(() => {
      const el = document.querySelector('.jg-title') as HTMLElement;
      const r = el.getBoundingClientRect();
      return { x: r.x, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    if (title.x <= 0) problems.push('标题左边出界');
    if (title.scrollWidth > title.clientWidth) problems.push('标题横向溢出');

    // 关键断言：注入 bug 后，**必须**检测到问题。
    // 若 problems 为空，说明这套检查根本抓不住这个 bug —— 检查是无效的。
    expect(
      problems.length,
      `注入「${what}」后检查竟然全过 —— 这条检查是无效的（problems 为空）`,
    ).toBeGreaterThan(0);
    console.log(`  ✓ 注入「${what}」后被抓住：${problems.slice(0, 3).join('；')}`);
  } finally {
    restore();
  }
}

test.describe('测试有效性（注入 bug 必须被抓住）', () => {
  test('B1 宫 1 画到右上 → 必须被抓', async ({ page }) => {
    await expectCaught(
      page,
      () => {
        writeFileSync(
          VIEW,
          ORIGINAL_VIEW.replace(
            'const order: BoardIndex[] = [7, 8, 9, 4, 5, 6, 1, 2, 3];',
            'const order: BoardIndex[] = [9, 8, 7, 6, 5, 4, 3, 2, 1];',
          ),
          'utf8',
        );
      },
      () => writeFileSync(VIEW, ORIGINAL_VIEW, 'utf8'),
      'B1 宫顺序倒置',
    );
  });

  test('B2 格 1 画到左上 → 必须被抓', async ({ page }) => {
    await expectCaught(
      page,
      () => {
        writeFileSync(
          VIEW,
          ORIGINAL_VIEW.replace(
            'btn.style.gridRow = String(cssRow(cellOriginPos.row, 3));',
            'btn.style.gridRow = String(cellOriginPos.row + 1);',
          ),
          'utf8',
        );
      },
      () => writeFileSync(VIEW, ORIGINAL_VIEW, 'utf8'),
      'B2 宫内上下翻转',
    );
  });

  test('B3 宫之间互相遮挡 → 必须被抓', async ({ page }) => {
    await expectCaught(
      page,
      () => {
        writeFileSync(
          CSS,
          ORIGINAL_CSS.replace(
            '.jg-board {\n  display: grid;\n  grid-template-columns: repeat(3, 1fr);',
            '.jg-board {\n  display: grid;\n  grid-template-columns: repeat(9, 1fr);',
          ),
          'utf8',
        );
      },
      () => writeFileSync(CSS, ORIGINAL_CSS, 'utf8'),
      'B3 外层网格列数错误',
    );
  });

  test('B5 标签压住格子 → 必须被抓', async ({ page }) => {
    await expectCaught(
      page,
      () => {
        writeFileSync(
          CSS,
          ORIGINAL_CSS.replace('bottom: -12px;\n  left: 2px;', 'top: 0;\n  left: 2px;'),
          'utf8',
        );
      },
      () => writeFileSync(CSS, ORIGINAL_CSS, 'utf8'),
      'B5 标签移回宫内',
    );
  });
});
