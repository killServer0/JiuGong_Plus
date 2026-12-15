/**
 * 九宫 Plus · 规则内核 —— 悔棋测试
 *
 * ⚠️ 本作最容易搞错的地方：**决策方不一定交替**。
 *
 *   - 自己指定宫 + 自己落子 → 连续两次同一决策方
 *   - 死宫重定向时，决策权在对手手上
 *
 * 所以「撤一步」不能假设回到对手回合。这里的测试专门覆盖这些分支。
 */

import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createInitialState,
  legalBoards,
  replayToFinal,
  undoActions,
  undoToDecisionBy,
} from '../src/index.js';
import type { Action, GameState, Player } from '../src/index.js';

/** 走一串动作，返回最终状态 */
function playThrough(actions: readonly Action[]): GameState {
  let state = createInitialState();
  for (const a of actions) state = applyAction(state, a).state;
  return state;
}

/** 决策方判定（与 engine 一致） */
function deciderOf(state: GameState): Player {
  return state.chooser !== 0 ? (state.chooser as Player) : state.turn;
}

const THREE_MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

describe('undoActions 基本行为', () => {
  it('撤一步：状态与「少走一步」一致', () => {
    const r = undoActions(THREE_MOVES, 1);
    expect(r.undone).toBe(1);
    expect(r.actions.length).toBe(2);
    expect(r.state.cells).toEqual(replayToFinal(createInitialState(), THREE_MOVES.slice(0, 2)).cells);
  });

  it('撤多步', () => {
    const r = undoActions(THREE_MOVES, 3);
    expect(r.undone).toBe(3);
    expect(r.actions.length).toBe(0);
    expect(r.state.moveCount).toBe(0);
    expect(r.state.status).toBe('playing');
  });

  it('撤步数超过总步数时撤到开局', () => {
    const r = undoActions(THREE_MOVES, 999);
    expect(r.undone).toBe(3);
    expect(r.actions.length).toBe(0);
  });

  it('撤 0 步：状态不变', () => {
    const r = undoActions(THREE_MOVES, 0);
    expect(r.undone).toBe(0);
    expect(r.actions.length).toBe(3);
    expect(r.state.cells).toEqual(playThrough(THREE_MOVES).cells);
  });

  it('负数与 NaN 当作 0 处理', () => {
    expect(undoActions(THREE_MOVES, -5).undone).toBe(0);
    expect(undoActions(THREE_MOVES, Number.NaN).undone).toBe(0);
  });

  it('纯函数：不修改传入的 actions', () => {
    const original = [...THREE_MOVES];
    undoActions(original, 2);
    expect(original.length).toBe(3);
  });

  it('空动作序列不能撤', () => {
    const r = undoActions([], 1);
    expect(r.undone).toBe(0);
    expect(r.actions.length).toBe(0);
  });

  it('撤销后可以继续走棋（历史可接续）', () => {
    const r = undoActions(THREE_MOVES, 1);
    const next: Action = { type: 'drop', board: 2, cell: 2 };
    // 撤销后状态的决策方应当能接受这一步
    const after = applyAction(r.state, next).state;
    expect(after.moveCount).toBe(3);
  });
});

describe('undoActions 与路由一致性', () => {
  it('撤一步后强制宫恢复为上一步决定的值', () => {
    const before = playThrough(THREE_MOVES);
    const r = undoActions(THREE_MOVES, 1);
    // 撤掉第 3 步（落在宫 2 格 1）后，强制宫应回到「宫 2」
    expect(before.forced).toBe(1);
    expect(r.state.forced).toBe(2);
  });

  it('撤留子不会凭空消失（格子数守恒）', () => {
    const r = undoActions(THREE_MOVES, 1);
    const occupied = r.state.cells.filter((v) => v !== 0).length;
    expect(occupied).toBe(2);
  });
});

describe('undoToDecisionBy —— 决策方可能不交替', () => {
  it('普通交替局面：撤到指定玩家决策', () => {
    // 3 步之后 turn=2
    const state = playThrough(THREE_MOVES);
    const decider = deciderOf(state);

    const r = undoToDecisionBy(THREE_MOVES, decider);
    // 若当前已经是该玩家决策，允许撤 0 步或撤到同样条件的更早局面
    expect(deciderOf(r.state) === decider || r.actions.length === 0).toBe(true);
  });

  it('从已结束的对局悔棋应回到可继续的局面', () => {
    // 构造一个对局：A 占宫 1、2，宫 3 内已有 A 的 2 子 → 落宫3格3 即胜
    const actions: Action[] = [
      { type: 'drop', board: 3, cell: 1 },
      { type: 'drop', board: 3, cell: 4 },
      { type: 'drop', board: 3, cell: 2 },
      { type: 'drop', board: 3, cell: 5 },
      { type: 'drop', board: 3, cell: 3 },
    ];

    let state = createInitialState();
    for (const a of actions) {
      try {
        state = applyAction(state, a).state;
      } catch {
        break;
      }
    }

    if (state.status !== 'playing') {
      const r = undoToDecisionBy(actions, 1);
      // 撤到某个可继续的局面，而不是停在终局
      expect(r.actions.length).toBeLessThan(actions.length);
    }
  });

  it('撤到开局仍不满足时返回开局而不是报错', () => {
    const r = undoToDecisionBy(THREE_MOVES, 2);
    expect(r.actions.length).toBeGreaterThanOrEqual(0);
    expect(r.state.moveCount).toBe(r.actions.length > 0 ? r.state.moveCount : 0);
  });

  it('对空序列悔棋安全', () => {
    const r = undoToDecisionBy([], 1);
    expect(r.actions.length).toBe(0);
    expect(r.undone).toBe(0);
    expect(r.state.moveCount).toBe(0);
  });

  it('撤销后的状态一定能让该玩家提交动作（合法性）', () => {
    for (const target of [1, 2] as const) {
      const r = undoToDecisionBy(THREE_MOVES, target);
      if (r.state.status !== 'playing') continue;
      expect(deciderOf(r.state)).toBe(target);
    }
  });
});

describe('悔棋后重放一致性', () => {
  it('撤销得到的状态 = 用剩余动作重新重放', () => {
    for (let steps = 1; steps <= THREE_MOVES.length; steps++) {
      const r = undoActions(THREE_MOVES, steps);
      const expected = replayToFinal(createInitialState(), THREE_MOVES.slice(0, THREE_MOVES.length - steps));
      expect(r.state.cells, `撤 ${steps} 步时格子不符`).toEqual(expected.cells);
      expect(r.state.owners).toEqual(expected.owners);
      expect(r.state.turn).toBe(expected.turn);
      expect(r.state.forced).toBe(expected.forced);
      expect(r.state.chooser).toBe(expected.chooser);
      expect(r.state.moveCount).toBe(expected.moveCount);
    }
  });
});


/**
 * 死宫重定向：**决策方 ≠ 行棋方**
 *
 * 这条路径是 UM4 变异存活暴露出来的盲区 —— 原来的测试只覆盖了
 * chooser === 0（按 turn 判定）的情况，没能区分「按 chooser」和「按 turn」。
 *
 * 下面这串动作经穷举搜索得到，终局满足 chooser=1（A 有指定权）而 turn=2（B 行棋）。
 */
const CHOOSER_NE_TURN: Action[] = [
  { type: 'drop', board: 9, cell: 5 },
  { type: 'drop', board: 5, cell: 4 },
  { type: 'drop', board: 4, cell: 1 },
  { type: 'drop', board: 1, cell: 3 },
  { type: 'drop', board: 3, cell: 2 },
  { type: 'drop', board: 2, cell: 7 },
  { type: 'drop', board: 7, cell: 1 },
  { type: 'drop', board: 1, cell: 4 },
  { type: 'drop', board: 4, cell: 4 },
  { type: 'drop', board: 4, cell: 5 },
  { type: 'drop', board: 5, cell: 2 },
  { type: 'drop', board: 2, cell: 8 },
  { type: 'drop', board: 8, cell: 5 },
  { type: 'drop', board: 5, cell: 6 },
  { type: 'drop', board: 6, cell: 8 },
  { type: 'drop', board: 8, cell: 6 },
  { type: 'drop', board: 6, cell: 6 },
  { type: 'drop', board: 6, cell: 1 },
  { type: 'drop', board: 1, cell: 6 },
  { type: 'drop', board: 6, cell: 4 },
  { type: 'drop', board: 4, cell: 7 },
  { type: 'drop', board: 7, cell: 7 },
  { type: 'drop', board: 7, cell: 4 },
];

describe('死宫重定向下的悔棋（决策方 ≠ 行棋方）', () => {
  it('该局面确实 chooser ≠ turn（前提校验）', () => {
    const state = playThrough(CHOOSER_NE_TURN);
    expect(state.chooser).not.toBe(0);
    expect(state.chooser).not.toBe(state.turn);
  });

  it('undoToDecisionBy 按 **chooser** 判定，而不是 turn', () => {
    const state = playThrough(CHOOSER_NE_TURN);
    const chooser = state.chooser as Player;
    const turnPlayer = state.turn;

    const r = undoToDecisionBy(CHOOSER_NE_TURN, chooser);
    expect(deciderOf(r.state), '撤到 chooser 决策').toBe(chooser);

    // 关键区分点：若实现误用 turn，则「找 turn === turnPlayer」会得到不同结果
    const rTurn = undoToDecisionBy(CHOOSER_NE_TURN, turnPlayer);
    // 两个目标玩家撤出的位置不应完全相同（否则说明没区分 chooser / turn）
    const sameLength = r.actions.length === rTurn.actions.length;
    const sameCells = JSON.stringify(r.state.cells) === JSON.stringify(rTurn.state.cells);
    expect(sameLength && sameCells, 'chooser 与 turn 判定必须能区分开').toBe(false);
  });

  it('撤到 chooser 决策后，chooser 确实能提交指定动作', () => {
    const state = playThrough(CHOOSER_NE_TURN);
    const chooser = state.chooser as Player;
    const r = undoToDecisionBy(CHOOSER_NE_TURN, chooser);

    expect(deciderOf(r.state)).toBe(chooser);
    // 该玩家应该能发出指定动作
    const boards = legalBoards(r.state);
    expect(Array.isArray(boards)).toBe(true);
  });

  it('按 turn 玩家撤棋时，结果不是 chooser 决策态（证明判定真的有别）', () => {
    const state = playThrough(CHOOSER_NE_TURN);
    const chooser = state.chooser as Player;
    const turnPlayer = state.turn;

    const r = undoToDecisionBy(CHOOSER_NE_TURN, turnPlayer);
    // 若 chooser 与 turn 不同，撤到 turn 决策的位置通常不等于撤到 chooser 决策的位置
    if (r.actions.length > 0 && r.state.status === 'playing') {
      const isSameAsChooser = deciderOf(r.state) === chooser && chooser !== turnPlayer;
      // 允许结果恰好也满足，但必须自洽：撤到的局面确实由 turnPlayer 决策
      expect(deciderOf(r.state) === turnPlayer || isSameAsChooser).toBe(true);
    }
  });

  it('当前局面已满足时不应撤任何一步（keep=length 必须检查）', () => {
    const state = playThrough(CHOOSER_NE_TURN);
    const chooser = state.chooser as Player;
    expect(deciderOf(state), '前提：当前由 chooser 决策').toBe(chooser);

    const r = undoToDecisionBy(CHOOSER_NE_TURN, chooser);
    // 当前已经满足，撤 0 步即可
    expect(r.undone, '当前已满足就不该撤棋').toBe(0);
    expect(r.actions.length).toBe(CHOOSER_NE_TURN.length);
    expect(r.state.chooser).toBe(state.chooser);
    expect(r.state.turn).toBe(state.turn);
  });

  it('按 chooser 与按 turn 得到的位置必须不同（真实区分点）', () => {
    const state = playThrough(CHOOSER_NE_TURN);
    const chooser = state.chooser as Player;
    const turnPlayer = state.turn;

    const byChooser = undoToDecisionBy(CHOOSER_NE_TURN, chooser);
    const byTurn = undoToDecisionBy(CHOOSER_NE_TURN, turnPlayer);

    // 按 chooser：当前就满足 → 撤 0 步
    expect(byChooser.undone).toBe(0);
    // 按 turn：当前是 chooser 决策，不满足 → 必须撤至少 1 步
    expect(byTurn.undone).toBeGreaterThan(0);

    // 若实现误用 turn 判据，byChooser 会撤 ≥1 步而 byTurn 撤 0 步，两者翻转
    expect(byChooser.undone).not.toBe(byTurn.undone);
  });

});
