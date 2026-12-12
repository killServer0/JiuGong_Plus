/**
 * 九宫 Plus · AI —— 合法着法枚举
 *
 * ⚠️ 本作有一个容易搞错的地方：**决策方不一定交替**。
 *
 * 「当前该谁决策」叫 decider：
 *   - 若有待指定（chooser ≠ 0）→ 决策方是 **chooser**（该宫的占领者）
 *   - 否则 → 决策方是 **turn**（行棋方）
 *
 * 两种情况会出现「同一个人连着决策两次」：
 *   1. chooser === turn：自己指定完宫，还要自己落子
 *   2. 刚落子的人占领了某个宫，而落点格位对应的宫也是他占的 →
 *      chooser 变成他自己，下一手仍由他决策
 *
 * 所以搜索时不能假设「每 ply 换边」，必须按 decider 判断。
 */

import { playableBoards } from '@jiugong/rules-core';
import type { Action, BoardIndex, CellIndex, GameState, Player } from '@jiugong/rules-core';

/** 首手禁落点（R3.3）：中心宫的中心格 */
const FORBIDDEN_FIRST = { board: 5, cell: 5 } as const;

/**
 * 当前状态的**决策方**。
 *
 * - 有待指定 → 该宫的占领者（可能是对手，见 R5.3）
 * - 否则 → 行棋方
 */
export function decider(state: GameState): Player {
  return state.chooser !== 0 ? (state.chooser as Player) : state.turn;
}

/**
 * 枚举某玩家在当前状态下可以发出的合法动作。
 *
 * - 有待指定且指定权在别人手上 → 返回空数组（现在不是他决策）
 * - 有待指定且指定权在他手上 → 所有活宫都可以被指定（R5.4）
 * - 否则 → 落子：强制宫内所有空格，或（无强制时）所有活宫的空格
 *   首手还要排除中心宫的中心格（R3.3）
 */
export function legalActions(state: GameState, player: Player): Action[] {
  if (state.status !== 'playing') return [];

  if (state.chooser !== 0) {
    if (state.chooser !== player) return [];
    return playableBoards(state).map((board) => ({ type: 'designate', player, board }));
  }

  const boards: BoardIndex[] =
    state.forced !== 0 ? [state.forced as BoardIndex] : playableBoards(state);

  const actions: Action[] = [];
  for (const board of boards) {
    for (let c = 1; c <= 9; c++) {
      const cell = c as CellIndex;
      if (state.cells[(board - 1) * 9 + (cell - 1)] !== 0) continue;
      // 首手禁中心宫的中心格（R3.3）
      if (!state.firstMoveDone && board === FORBIDDEN_FIRST.board && cell === FORBIDDEN_FIRST.cell) {
        continue;
      }
      actions.push({ type: 'drop', board, cell });
    }
  }
  return actions;
}

/**
 * 枚举「完整的一手」：指定（若有）+ 落子。
 *
 * 用于搜索时把两步当成一个决策单元（当同一个人连着决策两次时）。
 * 若指定权在对手手上，返回 null（这一步不是我们能决定的）。
 */
export interface TurnPlan {
  readonly actions: readonly Action[];
}

export function legalTurnPlans(state: GameState, player: Player): TurnPlan[] {
  if (state.status !== 'playing') return [];

  if (state.chooser !== 0) {
    if (state.chooser !== player) return [];
    // 只指定宫；落子由行棋方（可能是对手）完成
    return playableBoards(state).map((board) => ({
      actions: [{ type: 'designate', player, board }] as Action[],
    }));
  }

  // 落子
  const boards: BoardIndex[] =
    state.forced !== 0 ? [state.forced as BoardIndex] : playableBoards(state);

  const plans: TurnPlan[] = [];
  for (const board of boards) {
    for (let c = 1; c <= 9; c++) {
      const cell = c as CellIndex;
      if (state.cells[(board - 1) * 9 + (cell - 1)] !== 0) continue;
      if (!state.firstMoveDone && board === FORBIDDEN_FIRST.board && cell === FORBIDDEN_FIRST.cell) {
        continue;
      }
      plans.push({ actions: [{ type: 'drop', board, cell }] });
    }
  }
  return plans;
}
