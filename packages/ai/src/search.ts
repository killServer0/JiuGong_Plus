/**
 * 九宫 Plus · AI —— 搜索（固定根视角的 max/min + alpha-beta）
 *
 * 为什么不用经典 negamax：
 *   经典 negamax 靠「递归时换边 + 返回取负」实现极小化。
 *   但本作的**决策方不一定交替**（见 moves.ts）：
 *     - 自己指定宫 + 自己落子 → 连续两次同一决策方
 *     - 死宫重定向时，决策权在对手手上 → 可能连续多步都不是自己决策
 *   若把「换边」绑到决策方上，符号必然算错。
 *
 * 本实现的做法：**视角固定为根玩家**，
 *   - 当前决策方 == 根玩家 → 取**最大**（max）
 *   - 当前决策方 != 根玩家 → 取**最小**（min）
 *   返回值**始终是根玩家视角**的分值，递归里不做任何符号翻转。
 *
 * ⚠️ 关键：判断「是否取 max」只有**一处**表达式（`isMaximizing`），
 *    根节点与递归层共用它。若两处各写一遍，变异测试只能改到其中一处，
 *    另一处的错误就藏住了（本轮踩过：M2 变异存活）。
 */

import { tryApplyAction } from '@jiugong/rules-core';
import { nextRandom } from '@jiugong/rules-core';
import type { Action, GameState, Player } from '@jiugong/rules-core';
import { decider, legalActions } from './moves.js';
import { evaluate } from './evaluate.js';

/** 搜索配置 */
export interface SearchOptions {
  /** 最大搜索深度（ply） */
  readonly maxDepth: number;
  /** 候选着法上限：超过则按评估剪枝，降低难度 */
  readonly maxMoves?: number;
  /** 随机种子（用于同分打散） */
  readonly seed?: number;
  /** 节点预算，超出即返回当前最佳 */
  readonly nodeLimit?: number;
}

/** 搜索结果 */
export interface SearchResult {
  /** 最佳着法；无着法时为 null */
  readonly action: Action | null;
  /** 最佳分值（**根玩家视角**） */
  readonly score: number;
  /** 搜索节点数 */
  readonly nodes: number;
  /** 是否因节点预算耗尽而提前返回 */
  readonly truncated: boolean;
}

interface SearchCtx {
  nodes: number;
  budget: number;
  truncated: boolean;
}

/**
 * 搜索最优着法。
 *
 * @param state  当前局面
 * @param player **根玩家**（用 `decider(state)` 得到）—— 所有分值都从他的视角算
 */
export function searchBest(
  state: GameState,
  player: Player,
  options: SearchOptions,
): SearchResult {
  const ctx: SearchCtx = { nodes: 0, budget: options.nodeLimit ?? 200_000, truncated: false };
  const seed = options.seed ?? 0x2545f491;

  const actions = legalActions(state, player);
  if (actions.length === 0) {
    return { action: null, score: evaluate(state, player), nodes: ctx.nodes, truncated: false };
  }

  const ordered = orderMoves(state, actions, player, seed, options.maxDepth);
  const limited = options.maxMoves !== undefined ? ordered.slice(0, options.maxMoves) : ordered;

  /**
   * 根节点与递归层共用同一个 max/min 判断函数，
   * 避免「根节点写死 max、递归写 min」这类两处逻辑不一致的坑。
   */
  let best: Action | null = null;
  let bestScore = pickInitialBest(isMaximizing(state, player));

  for (const action of limited) {
    const next = tryApplyAction(state, action);
    if (!next) continue;
    const value = searchValue(next.state, options.maxDepth - 1, -Infinity, Infinity, player, options, ctx);
    if (isBetter(value, bestScore, isMaximizing(state, player))) {
      bestScore = value;
      best = action;
    }
  }

  return {
    action: best,
    score: bestScore === -Infinity || bestScore === Infinity ? evaluate(state, player) : bestScore,
    nodes: ctx.nodes,
    truncated: ctx.truncated,
  };
}

/**
 * **唯一**的「当前是否取最大值」判据。
 *
 * 根节点与递归层都调它 —— 这样一处改动就能同时影响两层，
 * 不会出现两处逻辑漂移。
 */
function isMaximizing(state: GameState, rootPlayer: Player): boolean {
  return decider(state) === rootPlayer;
}

/** 取 max 时初值为 -∞，取 min 时为 +∞ */
function pickInitialBest(maximizing: boolean): number {
  return maximizing ? -Infinity : Infinity;
}

/** 在 max / min 两种模式下比较两个分值 */
function isBetter(value: number, best: number, maximizing: boolean): boolean {
  return maximizing ? value > best : value < best;
}

/**
 * 搜索某个后续局面的分值 —— **始终是 rootPlayer 视角**。
 */
function searchValue(
  state: GameState,
  depth: number,
  alpha: number,
  beta: number,
  rootPlayer: Player,
  options: SearchOptions,
  ctx: SearchCtx,
): number {
  ctx.nodes++;
  if (ctx.nodes >= ctx.budget) {
    ctx.truncated = true;
    return evaluate(state, rootPlayer);
  }

  if (state.status !== 'playing') {
    return evaluate(state, rootPlayer);
  }

  const maximizing = isMaximizing(state, rootPlayer);
  const actions = legalActions(state, decider(state));
  if (actions.length === 0) {
    return evaluate(state, rootPlayer);
  }

  if (depth <= 0) {
    return evaluate(state, rootPlayer);
  }

  const ordered = orderMoves(state, actions, rootPlayer, 0x9e3779b9, depth);
  const width = widthForDepth(depth, options.maxMoves);
  const limited = width !== undefined ? ordered.slice(0, width) : ordered;

  let best = pickInitialBest(maximizing);

  for (const action of limited) {
    const next = tryApplyAction(state, action);
    if (!next) continue;

    const value = searchValue(next.state, depth - 1, alpha, beta, rootPlayer, options, ctx);

    if (isBetter(value, best, maximizing)) {
      best = value;
      if (maximizing) {
        if (best > alpha) alpha = best;
      } else {
        if (best < beta) beta = best;
      }
    }

    if (alpha >= beta) break; // beta 剪枝
  }

  return best === -Infinity || best === Infinity ? evaluate(state, rootPlayer) : best;
}

/**
 * 递归层的候选宽度。
 *
 * 宽度衰减是 alpha-beta 的标准优化：越深的地方候选越少。
 */
function widthForDepth(depth: number, rootWidth: number | undefined): number | undefined {
  if (rootWidth === undefined) return undefined;
  return Math.max(2, rootWidth >> Math.max(0, 8 - depth));
}

/**
 * 着法排序：先按即时评估分排序，同分用种子打散。
 *
 * ⚠️ 性能：每个节点对**每个候选**做一次完整 evaluate 很贵。
 * 所以浅层完整评估排序（剪枝效率高），深层用轻量排序。
 *
 * 用 tryApplyAction：某个候选若非法（例如首手禁中心格这类边界），
 * 直接跳过而不是让整个搜索崩掉。
 */
function orderMoves(
  state: GameState,
  actions: readonly Action[],
  player: Player,
  seed: number,
  depth: number,
): Action[] {
  const useFullEval = depth >= 4;

  const scored: Array<{ action: Action; instant: number; index: number }> = [];

  actions.forEach((action, index) => {
    const next = tryApplyAction(state, action);
    if (!next) return; // 非法着法，跳过

    const instant = useFullEval
      ? evaluate(next.state, player)
      : next.state.status === 'playing'
        ? cheapHeuristic(action)
        : 1_000_000;

    scored.push({ action, instant, index });
  });

  scored.sort((a, b) => {
    if (b.instant !== a.instant) return b.instant - a.instant;
    // 同分：按种子随机打散（确定性）
    const h = hash(`${seed}:${a.index}:${b.index}`);
    if (h !== 0) return h;
    return a.index - b.index;
  });

  return scored.map((s) => s.action);
}

/** 轻量启发（不做完整局面评估），只用于深层排序 */
function cheapHeuristic(action: { board: number }): number {
  // 中心宫更有价值（宫号 5 居中）
  return (5 - Math.abs(action.board - 5)) * 2;
}

/** 确定性哈希，用于同分打散 */
function hash(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h % 1000) / 500 - 1;
}

/** 便捷：取一个确定性的随机数（给上层做随机开局用） */
export function randomSeed(seed: number): number {
  return nextRandom(seed)[0];
}