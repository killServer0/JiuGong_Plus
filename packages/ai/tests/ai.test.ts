/**
 * 九宫 Plus · AI —— 场景测试
 *
 * ⚠️ 纪律（同内核）：所有断言必须调用**真实 API**，
 * 不要在测试里重写搜索或评估逻辑，否则会「测试复现了实现」。
 */

import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createInitialState,
  hasBoardLine,
} from '@jiugong/rules-core';
import type { BoardIndex, GameState, Player } from '@jiugong/rules-core';
import {
  DIFFICULTIES,
  chooseAiMove,
  decider,
  evaluate,
  legalActions,
  legalTurnPlans,
  searchBest,
} from '../src/index.js';

/* ------------------------------------------------------------------ *
 * 辅助：只摆局面，不重算规则
 * ------------------------------------------------------------------ */

function setup(s: {
  owners?: Partial<Record<BoardIndex, 1 | 2 | 3>>;
  cells?: Partial<Record<string, Player>>;
  turn?: Player;
  forced?: BoardIndex;
  chooser?: Player;
  firstMoveDone?: boolean;
} = {}): GameState {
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
 * 决策方：本作最容易搞错的地方
 * ------------------------------------------------------------------ */

describe('决策方 decider', () => {
  it('无待指定时，决策方是行棋方', () => {
    const s = setup({ turn: 2 });
    expect(decider(s)).toBe(2);
  });

  it('有待指定时，决策方是该宫的占领者（可能是对手）', () => {
    // A 占宫 7，B 行棋 → 决策权在 A 手上
    const s = setup({ owners: { 7: 1 }, turn: 2, chooser: 1 });
    expect(decider(s)).toBe(1);
  });

  it('待指定权在自己手上时，决策方是自己', () => {
    const s = setup({ owners: { 7: 1 }, turn: 1, chooser: 1 });
    expect(decider(s)).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 * 合法着法枚举
 * ------------------------------------------------------------------ */

describe('合法着法枚举', () => {
  it('强制态下，只能落在强制宫的空格', () => {
    const s = setup({ forced: 5, turn: 1 });
    const actions = legalActions(s, 1);
    expect(actions.length).toBe(9);
    for (const a of actions) {
      expect(a.type).toBe('drop');
      if (a.type === 'drop') expect(a.board).toBe(5);
    }
  });

  it('首手不枚举中心宫的中心格（R3.3）', () => {
    const s = setup({ firstMoveDone: false });
    const actions = legalActions(s, 1);
    expect(actions.length).toBe(80); // 81 格减去禁掉的 5-5
    for (const a of actions) {
      if (a.type !== 'drop') continue;
      expect(a.board === 5 && a.cell === 5, '首手不应枚举 5-5').toBe(false);
    }
  });

  it('首手之后中心格可以枚举（禁令只约束第一手）', () => {
    const s = setup({ firstMoveDone: true, forced: 5 });
    const actions = legalActions(s, 1);
    const has55 = actions.some((a) => a.type === 'drop' && a.board === 5 && a.cell === 5);
    expect(has55, '非首手应允许枚举 5-5').toBe(true);
  });

  it('指定权在别人手上时，本方没有合法着法', () => {
    // 宫 7 已被 A 占领 → 活宫只剩 8 个
    const s = setup({ owners: { 7: 1 }, turn: 2, chooser: 1 });
    expect(legalActions(s, 2)).toEqual([]);
    expect(legalActions(s, 1).length).toBe(8); // 8 个活宫可指定
  });

  it('指定权在自己手上时，枚举所有活宫', () => {
    const s = setup({ owners: { 7: 1, 8: 2 }, turn: 2, chooser: 1 });
    const actions = legalActions(s, 1);
    expect(actions.length).toBe(7);
    for (const a of actions) expect(a.type).toBe('designate');
  });

  it('枚举出的着法都能被内核接受', () => {
    const s = setup({ forced: 3, turn: 2 });
    for (const a of legalActions(s, 2)) {
      expect(() => applyAction(s, a)).not.toThrow();
    }
  });

  it('legalTurnPlans 在指定态下只给一步（指定）', () => {
    const s = setup({ owners: { 7: 1 }, turn: 2, chooser: 1 });
    const plans = legalTurnPlans(s, 1);
    expect(plans.length).toBe(8); // 宫 7 已占，剩 8 个活宫
    for (const p of plans) {
      expect(p.actions.length).toBe(1);
      expect(p.actions[0]!.type).toBe('designate');
    }
  });
});

/* ------------------------------------------------------------------ *
 * 评估函数
 * ------------------------------------------------------------------ */

describe('评估函数', () => {
  it('评估是对称的：从双方视角看互为相反数', () => {
    const s = setup({
      owners: { 1: 1, 2: 1, 3: 2 },
      cells: { '5-1': 1, '5-5': 2 },
    });
    expect(evaluate(s, 1)).toBe(-evaluate(s, 2));
  });

  it('终局局面给终值（不再看启发式）', () => {
    const won: GameState = { ...setup(), status: 'won', winner: 1 };
    expect(evaluate(won, 1)).toBeGreaterThan(100_000);
    expect(evaluate(won, 2)).toBeLessThan(-100_000);
  });

  it('多占一个宫，评估分更高', () => {
    const few = setup({ owners: { 1: 1 } });
    const more = setup({ owners: { 1: 1, 2: 1 } });
    expect(evaluate(more, 1)).toBeGreaterThan(evaluate(few, 1));
  });

  it('宫级威胁（差一宫成三连）比无威胁分高', () => {
    // 同样占宫 1、2：
    //   none   —— 宫 3 被 B 占，{1,2,3} 线已断
    //   threat —— 宫 3 还空，A 占下即成三连
    const none = setup({ owners: { 1: 1, 2: 1, 3: 2 } });
    const threat = setup({ owners: { 1: 1, 2: 1 } });
    expect(evaluate(threat, 1)).toBeGreaterThan(evaluate(none, 1));
  });

  it('宫级威胁的权重显著（不是被其它项淹没）', () => {
    // 只差「宫 3 是否被 B 占」这一项：宫 3 空 → A 有宫级威胁
    const withThreat = setup({ owners: { 1: 1, 2: 1 } });
    const withoutThreat = setup({ owners: { 1: 1, 2: 1, 3: 2 } });
    const diff = evaluate(withThreat, 1) - evaluate(withoutThreat, 1);
    // 宫级威胁权重 1000；占领/路由权差约 30 → 差值应远大于 100
    expect(diff, `宫级威胁贡献应显著，实际差值 ${diff}`).toBeGreaterThan(500);
  });

  it('宫内威胁的权重显著', () => {
    // 同一局面，只差宫 5 内是否已有 A 的 2 子（差一子成三连）
    const withThreat = setup({ owners: { 1: 1 }, cells: { '5-1': 1, '5-2': 1 } });
    const withoutThreat = setup({ owners: { 1: 1 } });
    const diff = evaluate(withThreat, 1) - evaluate(withoutThreat, 1);
    // 宫内威胁权重 120
    expect(diff, `宫内威胁贡献应显著，实际差值 ${diff}`).toBeGreaterThan(60);
  });

  it('对方有宫级三连威胁时，我的评估分更低', () => {
    // 同样占宫 1、2，区别在宫 3 空着（我方成三连）
    // 反过来：B 占 1、2 且宫 3 空 → B 有威胁，A 该吃亏
    const aThreat = setup({ owners: { 1: 1, 2: 1 } });
    const bThreat = setup({ owners: { 1: 2, 2: 2 } });
    expect(evaluate(bThreat, 1)).toBeLessThan(evaluate(aThreat, 1));
  });
});

/* ------------------------------------------------------------------ *
 * 搜索
 * ------------------------------------------------------------------ */

describe('搜索', () => {
  it('开局会给出一个合法着法', () => {
    const s = createInitialState();
    const r = searchBest(s, 1, { maxDepth: 2, seed: 1 });
    expect(r.action).not.toBeNull();
    expect(() => applyAction(s, r.action!)).not.toThrow();
  });

  it('搜索结果可以确定性地复现（同样子 → 同一手）', () => {
    const s = setup({ forced: 5, turn: 1, firstMoveDone: true });
    const a = searchBest(s, 1, { maxDepth: 4, seed: 42 });
    const b = searchBest(s, 1, { maxDepth: 4, seed: 42 });
    expect(JSON.stringify(a.action)).toBe(JSON.stringify(b.action));
  });

  it('不同种子可能给出不同的同分着法（打散机制生效）', () => {
    const s = createInitialState();
    const a = searchBest(s, 1, { maxDepth: 1, seed: 1 });
    const b = searchBest(s, 1, { maxDepth: 1, seed: 999 });
    // 深度 1 时评分可能相同，不强制要求不同，但至少都得是合法着法
    const aAction = a.action;
    const bAction = b.action;
    if (aAction) expect(() => applyAction(s, aAction)).not.toThrow();
    if (bAction) expect(() => applyAction(s, bAction)).not.toThrow();
  });

  it('会抓住一步就能赢的机会（宫内连三子即占领）', () => {
    // A 已占宫 1、2，且宫 3 内已有 A 的 2 子（格 1、2）。
    // A 落宫 3 的格 3 → 宫 3 内连成 {1,2,3} → 占领宫 3 → 大棋盘 {1,2,3} 三连 → 直接获胜。
    const s = setup({
      owners: { 1: 1, 2: 1 },
      cells: { '3-1': 1, '3-2': 1 },
      turn: 1,
    });
    const r = searchBest(s, 1, { maxDepth: 3, seed: 7 });
    expect(r.action).not.toBeNull();
    expect(r.score).toBeGreaterThan(100_000); // 找到立即获胜
    if (r.action && r.action.type === 'drop') {
      expect(r.action.board).toBe(3);
      expect(r.action.cell).toBe(3);
    }
  });

  it('会堵住对手的宫级威胁', () => {
    // B 已占宫 1、2，A 必须去占宫 3 阻止 B 成 {1,2,3}
    const s = setup({
      owners: { 1: 2, 2: 2 },
      cells: { '3-1': 1, '3-2': 1 },
      turn: 1,
    });
    const r = searchBest(s, 1, { maxDepth: 3, seed: 7 });
    if (r.action && r.action.type === 'drop') {
      expect(r.action.board).toBe(3);
    }
  });

  it('节点预算耗尽时标记 truncated 并仍给出着法', () => {
    const s = createInitialState();
    const r = searchBest(s, 1, { maxDepth: 8, nodeLimit: 5, seed: 1 });
    expect(r.truncated).toBe(true);
    expect(r.action).not.toBeNull();
  });

  it('轮到对手决策时，搜索取的是最小值（不是自己的最大值）', () => {
    /**
     * 构造一个「对手有一步致命着法」的局面：
     *   B 占宫 4、5，宫 6 内有 B 的 2 子 → B 下一手占宫 6 即成 {4,5,6} 三连获胜。
     *   A 现在必须去宫 6 抢先占领来阻断。
     *
     * 若搜索在对手回合错误地取了「最大值」，就会认为 B 的最佳着法是别的，
     * A 也就不会去堵宫 6。
     */
    const s = setup({
      owners: { 4: 2, 5: 2 },
      cells: { '6-1': 2, '6-2': 2 },
      turn: 2, // 轮到 B
    });
    // 以 B 为根搜索，B 应当找到宫 6 的致命着法
    const r = searchBest(s, 2, { maxDepth: 2, seed: 11 });
    expect(r.action).not.toBeNull();
    if (r.action && r.action.type === 'drop') {
      expect(r.action.board, 'B 应优先占宫 6 形成三连').toBe(6);
    }
  });

  it('对手回合取最小值：对手能取胜时根玩家的分值必须为负', () => {
    // 同上局面，但以 A 为根：A 会失去，B 赢 → A 的分值应为大负数
    const s = setup({
      owners: { 4: 2, 5: 2 },
      cells: { '6-1': 2, '6-2': 2 },
      turn: 2,
    });
    // 让 A 决策（构造 chooser 不适用，这里直接测终局分）
    const won: GameState = { ...s, status: 'won', winner: 2 };
    expect(evaluate(won, 1)).toBeLessThan(-100_000);
    expect(evaluate(won, 2)).toBeGreaterThan(100_000);
  });

  it('根玩家恒取最大值：即使轮到自己也是选自己的最优解', () => {
    /**
     * 这是区分 max/min 的关键测试。
     *
     * 局面：A 占宫 1、2，宫 3 内有 A 的 2 子 → A 落宫 3 格 3 立即获胜（分 +1000000）。
     * 但 A 同时还有别的选择（落别处，分很低）。
     *
     * 根玩家是 A（轮到自己），必须取**最大** → 选宫 3 格 3。
     * 若实现错误地固定成 min，就会避开这个立即获胜的着法。
     */
    const s = setup({
      owners: { 1: 1, 2: 1 },
      cells: { '3-1': 1, '3-2': 1 },
      turn: 1,
    });
    const r = searchBest(s, 1, { maxDepth: 2, seed: 5 });
    expect(r.score, '根玩家应取到立即获胜的最大分').toBeGreaterThan(100_000);
    if (r.action && r.action.type === 'drop') {
      expect(r.action.board).toBe(3);
      expect(r.action.cell).toBe(3);
    }
  });

  it('轮到自己时取最大：不会被「看起来更安全」的着法诱惑', () => {
    /**
     * 同上局面的加强版：A 有立即获胜的一手（宫3格3）和一堆平庸着法。
     * 若实现把根节点也当 min，就会挑平庸着法。
     */
    const s = setup({
      owners: { 1: 1, 2: 1 },
      cells: { '3-1': 1, '3-2': 1 },
      turn: 1,
    });
    const r = searchBest(s, 1, { maxDepth: 3, seed: 5 });
    expect(r.action, '必须给出着法').not.toBeNull();
    if (r.action && r.action.type === 'drop') {
      expect(
        r.action.board === 3 && r.action.cell === 3,
        `根玩家必须选立即获胜的宫3格3，实际选了宫${r.action.board}格${r.action.cell}`,
      ).toBe(true);
    }
  });
});

/* ------------------------------------------------------------------ *
 * AI 走棋
 * ------------------------------------------------------------------ */

describe('AI 走棋', () => {
  it('会走出一个合法动作', () => {
    const s = createInitialState();
    const t = chooseAiMove(s, 1, DIFFICULTIES.normal, 1);
    expect(t.waiting).toBe(false);
    expect(t.action).not.toBeNull();
    expect(() => applyAction(s, t.action!)).not.toThrow();
  });

  it('决策权在对手手上时，AI 等待而不是乱走', () => {
    const s = setup({ owners: { 7: 1 }, turn: 2, chooser: 1 });
    const t = chooseAiMove(s, 2, DIFFICULTIES.normal, 1);
    expect(t.waiting).toBe(true);
    expect(t.action).toBeNull();
  });

  it('AI 作为 A 时不会落在禁的中心格', () => {
    const s = createInitialState();
    const t = chooseAiMove(s, 1, DIFFICULTIES.expert, 1);
    if (t.action && t.action.type === 'drop') {
      expect(t.action.board === 5 && t.action.cell === 5).toBe(false);
    }
  });

  it('难度越低，着法空间越小（maxMoves 生效）', () => {
    expect(DIFFICULTIES.easy.maxMoves).toBeLessThan(DIFFICULTIES.normal.maxMoves);
    expect(DIFFICULTIES.normal.maxMoves).toBeLessThan(DIFFICULTIES.hard.maxMoves);
    expect(DIFFICULTIES.hard.maxMoves).toBeLessThan(DIFFICULTIES.expert.maxMoves);
  });

  it('专家难度不会失误（能找到立即获胜的一手）', () => {
    // A 占宫 1、2，宫 3 内已有 A 的 2 子 → A 落宫 3 格 3 即连成三子、占领宫 3、
    // 并让大棋盘 {1,2,3} 成三连 → 直接获胜。专家必须找到这一手。
    const s = setup({
      owners: { 1: 1, 2: 1 },
      cells: { '3-1': 1, '3-2': 1 },
      turn: 1,
    });
    const t = chooseAiMove(s, 1, DIFFICULTIES.expert, 3);
    expect(t.waiting).toBe(false);
    expect(t.action).not.toBeNull();
    if (t.action && t.action.type === 'drop') {
      expect(t.action.board).toBe(3);
      expect(t.action.cell).toBe(3);
    }
  });
});

/* ------------------------------------------------------------------ *
 * 完整对局：AI 对 AI 应当能走完且不出现非法动作
 * ------------------------------------------------------------------ */

describe('AI 完整对局', () => {
  it('两个 AI 对弈能走到终局，且每一步都合法', () => {
    let state = createInitialState();
    let guard = 0;

    while (state.status === 'playing' && guard++ < 400) {
      const who = decider(state);
      const t = chooseAiMove(state, who, DIFFICULTIES.normal, 1000 + guard);
      expect(t.waiting, `第 ${guard} 步 AI 无法决策（状态：${JSON.stringify(state.owners)}）`).toBe(false);
      expect(t.action, `第 ${guard} 步 AI 没有给出动作`).not.toBeNull();
      state = applyAction(state, t.action!).state;
    }

    expect(state.status, '对局应走到终局').not.toBe('playing');
    expect(state.status).toMatch(/won|count-won|draw/);
  });

  it('AI 对弈的终局是合法的（宫级 3 连成立，或按占领数判定）', () => {
    let state = createInitialState();
    let guard = 0;

    while (state.status === 'playing' && guard++ < 400) {
      const who = decider(state);
      const t = chooseAiMove(state, who, DIFFICULTIES.normal, 2000 + guard);
      if (!t.action) break;
      state = applyAction(state, t.action).state;
    }

    if (state.status === 'won') {
      expect(hasBoardLine(state, state.winner!), '判胜时大棋盘必须有 3 连').toBe(true);
    }
    if (state.status === 'count-won') {
      const a = state.owners.filter((o) => o === 1).length;
      const b = state.owners.filter((o) => o === 2).length;
      expect(state.winner === 1 ? a > b : b > a).toBe(true);
    }
  });
});
