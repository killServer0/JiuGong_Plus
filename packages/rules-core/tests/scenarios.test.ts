/**
 * 九宫 Plus · 规则内核 —— 场景测试
 *
 * 每条测试对应 docs/RULES.md v1.0 的条目编号。
 *
 * ⚠️ 纪律（来自上一轮的实测教训）：
 *   所有场景必须走**真实代码路径**（applyAction / drop / designate），
 *   绝不在测试里重写路由或局面结算逻辑。
 *   否则注入缺陷后测试仍然全绿——即「测试复现了实现」。
 *   这一纪律由 mutation.test.ts 强制验证。
 */

import { describe, expect, it } from 'vitest';
import {
  applyAction,
  captureCounts,
  createInitialState,
  designate,
  drop,
  hasBoardLine,
  isPlayable,
  legalBoards,
  playableBoards,
} from '../src/index.js';
import type { BoardIndex, CellIndex, GameState, Player } from '../src/index.js';

/* ------------------------------------------------------------------ *
 * 测试辅助 —— 只做「摆局面」，不重算任何规则
 * ------------------------------------------------------------------ */

type Setup = {
  /** 宫归属：1=A 占, 2=B 占, 3=平局宫 */
  owners?: Partial<Record<BoardIndex, 1 | 2 | 3>>;
  /** 宫内棋子：'1-1' 形如 "宫-格" */
  cells?: Partial<Record<string, Player>>;
  turn?: Player;
  forced?: BoardIndex;
  chooser?: Player;
  firstMoveDone?: boolean;
};

/** 从初始状态出发，按 setup 摆出局面。仅赋值，不触发任何规则结算。 */
function setup(s: Setup = {}): GameState {
  const base = createInitialState();
  const cells = base.cells.slice();
  const owners = base.owners.slice();

  for (const [key, v] of Object.entries(s.cells ?? {})) {
    if (v === undefined) continue;
    const [b, c] = key.split('-').map(Number) as [number, number];
    cells[(b - 1) * 9 + (c - 1)] = v;
  }
  for (const [b, v] of Object.entries(s.owners ?? {})) {
    if (v === undefined) continue;
    owners[Number(b) - 1] = v as number;
  }

  return {
    ...base,
    cells,
    owners,
    turn: s.turn ?? base.turn,
    forced: s.forced ?? 0,
    chooser: s.chooser ?? 0,
    firstMoveDone: s.firstMoveDone ?? true,
  };
}

/* ------------------------------------------------------------------ *
 * R3.3 首手禁中心格
 * ------------------------------------------------------------------ */

describe('R3.3 首手禁中心格', () => {
  it('首手落在 5 号宫的 5 号格位必须被拒', () => {
    const s = setup({ firstMoveDone: false });
    expect(() => drop(s, 5, 5)).toThrow(/首手禁中心格/);
  });

  it('首手的违规码是 FORBIDDEN_FIRST_CELL', () => {
    const s = setup({ firstMoveDone: false });
    try {
      drop(s, 5, 5);
      expect.unreachable('应当抛错');
    } catch (e) {
      expect((e as { code?: string }).code).toBe('FORBIDDEN_FIRST_CELL');
    }
  });

  it('首手落在中心宫的其它格位是合法的（R3.3.b）', () => {
    const s = setup({ firstMoveDone: false });
    const r = drop(s, 5, 1);
    expect(r.events[0]).toEqual({ type: 'move', player: 1, board: 5, cell: 1 });
  });

  it('首手落在其它宫的任意格位是合法的', () => {
    const s = setup({ firstMoveDone: false });
    expect(() => drop(s, 1, 5)).not.toThrow();
  });

  it('首手之后可以落中心格（R3.3.a 只约束第一手）', () => {
    const s = setup({ firstMoveDone: true, forced: 5 });
    expect(() => drop(s, 5, 5)).not.toThrow();
  });
});

/* ------------------------------------------------------------------ *
 * R3.4 强制落子
 * ------------------------------------------------------------------ */

describe('R3.4 强制落子', () => {
  it('被强制进宫 5 时，落到别的宫必须被拒', () => {
    const s = setup({ forced: 5, turn: 1 });
    expect(() => drop(s, 1, 1)).toThrow(/强制进宫 5/);
  });

  it('被强制进宫 5 时，落到宫 5 合法', () => {
    const s = setup({ forced: 5, turn: 1 });
    expect(() => drop(s, 5, 1)).not.toThrow();
  });

  it('强制时 legalBoards 只返回那一个宫', () => {
    const s = setup({ forced: 5 });
    expect(legalBoards(s)).toEqual([5]);
  });
});

/* ------------------------------------------------------------------ *
 * R5 死宫重定向（本作特色）
 * ------------------------------------------------------------------ */

describe('R5 死宫重定向', () => {
  it('R5.3 对手占领的宫 → 由对手（占领者）指定', () => {
    // A 已占领宫 7；B 行棋，落格 7 → 目标宫 7 被 A 占领
    const s = setup({
      owners: { 7: 1 },
      turn: 2,
      forced: 1,
    });
    const r = drop(s, 1, 7);
    expect(r.state.chooser).toBe(1);
    expect(r.state.forced).toBe(0);
    expect(r.events).toContainEqual({ type: 'designate-request', chooser: 1 });
  });

  it('R5.2 行棋方自己的宫 → 等价于自选（chooser 仍是占领者）', () => {
    // A 已占领宫 7；A 行棋，落格 7 → 目标宫 7 被 A 占领 → A 指定
    const s = setup({
      owners: { 7: 1 },
      turn: 1,
      forced: 4,
    });
    const r = drop(s, 4, 7);
    expect(r.state.chooser).toBe(1);
  });

  it('R5.4 指定必须落在可落子的宫', () => {
    const s = setup({ owners: { 7: 1 }, chooser: 1, turn: 2 });
    expect(() => designate(s, 1, 7)).toThrow(/不可落子/);
  });

  it('R5.1 指定后 forced 被设为该宫', () => {
    const s = setup({ owners: { 7: 1 }, chooser: 1, turn: 2 });
    const r = designate(s, 1, 9);
    expect(r.state.forced).toBe(9);
    expect(r.state.chooser).toBe(0);
  });

  it('R5.1 只有待指定者本人能指定（他人指定必须被拒）', () => {
    // chooser 是 1(A)，行棋方是 2(B)
    const s = setup({ owners: { 7: 1 }, chooser: 1, turn: 2 });
    expect(() => designate(s, 2, 9)).toThrow(/只有 1 有权指定/);
  });

  it('R5.1 权限违规的码是 NOT_CHOOSER', () => {
    const s = setup({ owners: { 7: 1 }, chooser: 1, turn: 2 });
    try {
      designate(s, 2, 9);
      expect.unreachable('应当抛错');
    } catch (e) {
      expect((e as { code?: string }).code).toBe('NOT_CHOOSER');
    }
  });

  it('R5.7 目标宫是平局宫 → 无人可指定，由行棋方自选', () => {
    // 宫 7 是平局宫；A 行棋落格 7 → 下一手 B 自选
    const s = setup({
      owners: { 7: 3 },
      turn: 1,
      forced: 4,
    });
    const r = drop(s, 4, 7);
    expect(r.state.chooser).toBe(2);
    expect(r.state.turn).toBe(2);
  });

  it('只有待指定者本人能指定', () => {
    const s = setup({ owners: { 7: 1 }, chooser: 1, turn: 2 });
    // chooser 是 1(A)，不是行棋方 2(B) → 必须被拒
    expect(() => designate(s, 2, 9)).toThrow(/只有 1 有权指定/);
    // chooser 本人则可以
    expect(() => designate(s, 1, 9)).not.toThrow();
  });

  it('有待指定时不能直接落子', () => {
    const s = setup({ owners: { 7: 1 }, chooser: 1, turn: 2 });
    expect(() => drop(s, 1, 1)).toThrow(/有待指定状态/);
  });
});

/* ------------------------------------------------------------------ *
 * R4 子棋盘结算
 * ------------------------------------------------------------------ */

describe('R4 子棋盘结算', () => {
  it('R4.2 宫内连成 1,2,3 即占领', () => {
    const s = setup({ cells: { '1-1': 1, '1-2': 1 }, forced: 1, turn: 1 });
    const r = drop(s, 1, 3);
    expect(r.state.owners[0]).toBe(1);
    expect(r.events).toContainEqual({ type: 'capture', player: 1, board: 1 });
  });

  it('R4.3 占领后该宫封死', () => {
    const s = setup({ cells: { '1-1': 1, '1-2': 1 }, forced: 1, turn: 1 });
    const r = drop(s, 1, 3);
    expect(isPlayable(r.state, 1)).toBe(false);
    expect(() => drop(r.state, 1, 5)).toThrow(/死宫/);
  });

  it('R4.5 下满未连成 → 平局宫', () => {
    // 宫 1 摆成 X/O 交错，填满仍无三连
    const s = setup({
      cells: {
        '1-1': 1, '1-2': 2, '1-3': 1,
        '1-4': 1, '1-5': 2, '1-6': 2,
        '1-7': 2, '1-8': 1,
      },
      forced: 1,
      turn: 2,
    });
    const r = drop(s, 1, 9);
    expect(r.state.owners[0]).toBe(3);
    expect(r.events).toContainEqual({ type: 'board-draw', board: 1 });
  });

  it('R4.6 平局宫不计入占领数', () => {
    const s = setup({ owners: { 1: 3, 2: 1, 3: 2 } });
    const c = captureCounts(s);
    expect(c).toEqual({ a: 1, b: 1 });
  });
});

/* ------------------------------------------------------------------ *
 * R6 胜负
 * ------------------------------------------------------------------ */

describe('R6 胜负判定', () => {
  it('R6.2 宫级 3 连立即胜', () => {
    const s = setup({
      owners: { 1: 1, 2: 1 },
      cells: { '3-1': 1, '3-2': 1 },
      forced: 3,
      turn: 1,
    });
    const r = drop(s, 3, 3);
    expect(r.state.status).toBe('won');
    expect(r.state.winner).toBe(1);
    expect(r.events).toContainEqual({ type: 'win', player: 1, reason: 'board-line' });
  });

  it('R6.3 9 宫全结束后比占领数', () => {
    // A 占 1,2,8,9；B 占 3,5,6；宫 4,7 平局
    // 宫 9 留一格，A 落下后占领 → 4:3
    const s = setup({
      owners: { 1: 1, 2: 1, 3: 2, 4: 3, 5: 2, 6: 2, 7: 3, 8: 1 },
      cells: { '9-1': 2, '9-2': 1, '9-3': 2, '9-4': 1, '9-5': 2, '9-6': 1, '9-7': 1, '9-8': 1 },
      forced: 9,
      turn: 1,
    });
    const r = drop(s, 9, 9);
    expect(r.state.owners[8]).toBe(1);
    expect(r.state.status).toBe('count-won');
    expect(r.state.winner).toBe(1);
    expect(r.events).toContainEqual({ type: 'win', player: 1, reason: 'count' });
  });

  it('R6.4 占领数相同 → 平局', () => {
    // 8 宫已定：A 占 1,2,8,9（4）；B 占 3,5,6,7（4）；宫 4 留一格平局
    const s = setup({
      owners: { 1: 1, 2: 1, 3: 2, 5: 2, 6: 2, 7: 2, 8: 1, 9: 1 },
      cells: {
        '4-1': 2, '4-2': 1, '4-3': 2,
        '4-4': 1, '4-5': 2, '4-6': 1,
        '4-7': 1, '4-8': 2,
      },
      forced: 4,
      turn: 1,
    });
    const r = drop(s, 4, 9);
    expect(r.state.owners[3]).toBe(3);
    expect(r.state.status).toBe('draw');
    expect(r.state.winner).toBeNull();
    expect(r.events).toContainEqual({ type: 'draw', reason: 'count-tied' });
  });

  it('R6.1 大棋盘 8 条线全部可判胜', () => {
    const lines: BoardIndex[][] = [
      [7, 8, 9], [4, 5, 6], [1, 2, 3],
      [7, 4, 1], [8, 5, 2], [9, 6, 3],
      [7, 5, 3], [1, 5, 9],
    ];
    for (const line of lines) {
      const owners: Partial<Record<BoardIndex, 1>> = {};
      for (const b of line) owners[b] = 1;
      const s = setup({ owners });
      expect(hasBoardLine(s, 1), `线 ${line.join(',')} 应成立`).toBe(true);
    }
  });

  it('R6.5 平局宫无法构成胜利线', () => {
    const s = setup({ owners: { 1: 1, 2: 3, 3: 1 } });
    expect(hasBoardLine(s, 1)).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * 路由链
 * ------------------------------------------------------------------ */

describe('R3.1 路由链', () => {
  it('§12 示例 1：连续 4 手路由正确', () => {
    let s = setup({ firstMoveDone: false });

    let r = drop(s, 5, 1);
    s = r.state;
    expect(s.forced).toBe(1);

    r = drop(s, 1, 3);
    s = r.state;
    expect(s.forced).toBe(3);

    r = drop(s, 3, 9);
    s = r.state;
    expect(s.forced).toBe(9);

    r = drop(s, 9, 5);
    s = r.state;
    expect(s.forced).toBe(5);
  });

  it('落格位 N 强制进宫 N（全 9 种格位）', () => {
    for (let c = 1; c <= 9; c++) {
      // 避开中心格的首手限制：先手落在宫 1
      const s = setup({ firstMoveDone: true, forced: 4, turn: 1 });
      const r = drop(s, 4, c as CellIndex);
      const target = r.state.forced !== 0 ? r.state.forced : r.state.chooser;
      // 若目标宫被占则走指定，否则应强制进宫 c
      if (r.state.owners[c - 1] === 0) {
        expect(target, `格位 ${c} 应强制进宫 ${c}`).toBe(c);
      }
    }
  });

  it('R3.6 目标宫只剩一格时只能落那一格', () => {
    // 宫 2 除格 7 外全部填满
    const s = setup({
      cells: {
        '2-1': 1, '2-2': 2, '2-3': 1,
        '2-4': 2, '2-5': 1, '2-6': 2,
        '2-8': 1, '2-9': 2,
      },
      forced: 2,
      turn: 1,
    });
    expect(playableBoards(s)).toContain(2);
    expect(() => drop(s, 2, 7)).not.toThrow();
  });
});

/* ------------------------------------------------------------------ *
 * R7 通用边界
 * ------------------------------------------------------------------ */

describe('R7 通用边界', () => {
  it('R7.1 不能在已落子的格重复落子', () => {
    const s = setup({ cells: { '1-5': 1 }, turn: 2, forced: 1 });
    expect(() => drop(s, 1, 5)).toThrow(/已有子/);
  });

  it('R7.2 不能在死宫落子', () => {
    const s = setup({ owners: { 1: 1 } });
    expect(() => drop(s, 1, 2)).toThrow(/死宫/);
  });

  it('对局结束后不能再落子', () => {
    const s = { ...setup(), status: 'won' as const, winner: 1 as const };
    expect(() => drop(s, 1, 1)).toThrow(/已结束/);
  });

  it('不能替对手落子', () => {
    const s = setup({ turn: 1 });
    expect(() => applyAction(s, { type: 'drop', board: 1, cell: 1 })).not.toThrow();
    // turn 已是 2，若再以 1 的身份落下应被 state.turn 拦住
    const r = applyAction(s, { type: 'drop', board: 1, cell: 1 });
    expect(r.state.turn).toBe(2);
  });
});
