/**
 * 九宫 Plus · AI —— 对局驱动
 *
 * 把 AI 包装成「可下棋的一手」：
 *   - 处理「指定 + 落子」的两步
 *   - 处理决策权在对手手里的情况（此时 AI 只能等）
 *   - 难度：深度 + 候选着法上限 + 随机扰动
 */

import { tryApplyAction } from '@jiugong/rules-core';
import type { Action, GameState, Player } from '@jiugong/rules-core';
import { decider, legalActions } from './moves.js';
import { searchBest } from './search.js';

/** 难度档位 */
export interface Difficulty {
  readonly name: string;
  /** 搜索深度 */
  readonly depth: number;
  /** 候选着法上限（越小越弱） */
  readonly maxMoves: number;
  /** 节点预算 */
  readonly nodeLimit: number;
  /** 选错着法的概率（0–1），越高越"毛躁" */
  readonly blunderRate: number;
}

export const DIFFICULTIES: Record<'easy' | 'normal' | 'hard' | 'expert', Difficulty> = {
  easy: { name: '简单', depth: 1, maxMoves: 4, nodeLimit: 2_000, blunderRate: 0.35 },
  normal: { name: '普通', depth: 3, maxMoves: 10, nodeLimit: 30_000, blunderRate: 0.12 },
  hard: { name: '困难', depth: 5, maxMoves: 24, nodeLimit: 120_000, blunderRate: 0.03 },
  expert: { name: '专家', depth: 8, maxMoves: 64, nodeLimit: 400_000, blunderRate: 0 },
};

/** AI 的一次决策结果 */
export interface AiTurn {
  /** 要执行的动作（可能为空 —— 决策权在对手手上时 AI 只能等） */
  readonly action: Action | null;
  /** 搜索分值 */
  readonly score: number;
  /** 是否真的在等对手决策 */
  readonly waiting: boolean;
  /** 评估分（便于调试与 UI 展示） */
  readonly evaluation: number;
}

/**
 * 让 AI 在当前局面走一步。
 *
 * @param state 当前局面
 * @param aiPlayer AI 执子方（A=1 / B=2）
 */
export function chooseAiMove(
  state: GameState,
  aiPlayer: Player,
  difficulty: Difficulty,
  seed = 0x2545f491,
): AiTurn {
  if (state.status !== 'playing') {
    return { action: null, score: 0, waiting: false, evaluation: 0 };
  }

  const who = decider(state);

  // 决策权在对手手上 → AI 这一手做不了主，只能等
  if (who !== aiPlayer) {
    return { action: null, score: 0, waiting: true, evaluation: 0 };
  }

  const actions = legalActions(state, aiPlayer);
  if (actions.length === 0) {
    return { action: null, score: 0, waiting: true, evaluation: 0 };
  }

  const result = searchBest(state, aiPlayer, {
    maxDepth: difficulty.depth,
    maxMoves: difficulty.maxMoves,
    nodeLimit: difficulty.nodeLimit,
    seed,
  });

  if (!result.action) {
    return { action: null, score: result.score, waiting: true, evaluation: result.score };
  }

  // 按难度掺入"失误"：从候选里挑一个不是最优的
  let chosen = result.action;
  if (difficulty.blunderRate > 0) {
    const r = pseudoRandom(seed ^ state.moveCount);
    if (r < difficulty.blunderRate && actions.length > 1) {
      const others = actions.filter((a) => !sameAction(a, chosen));
      if (others.length > 0) {
        chosen = others[Math.floor(pseudoRandom(seed ^ (state.moveCount + 7)) * others.length)]!;
      }
    }
  }

  const next = tryApplyAction(state, chosen);
  return {
    action: next ? chosen : null,
    score: result.score,
    waiting: next === null,
    evaluation: result.score,
  };
}

/** 两个动作是否相同 */
function sameAction(a: Action, b: Action): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'drop' && b.type === 'drop') {
    return a.board === b.board && a.cell === b.cell;
  }
  if (a.type === 'designate' && b.type === 'designate') {
    return a.board === b.board && a.player === b.player;
  }
  return false;
}

/** 确定性伪随机 [0,1) */
function pseudoRandom(seed: number): number {
  let x = (seed ^ 0x9e3779b9) >>> 0;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  x >>>= 0;
  return x / 4294967296;
}
