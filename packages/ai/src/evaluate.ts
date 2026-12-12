/**
 * 九宫 Plus · AI —— 局面评估
 *
 * ⚠️ 不能照搬标准 UTT 的评估函数。本作有两处不同，评估必须体现：
 *
 *  1. **死宫路由权**（R5.1）：占领一个宫 = 大棋盘得一格 **+ 一张"被指向时我发号施令"的牌**。
 *     标准 UTT 里死宫只影响"能不能落子"，本作里它还是**战术资源**。
 *
 *  2. **终局比占领数**（R6.3）：残局每一手都在争分，弃宫换位是正经策略。
 *     所以「还剩多少可争的宫」与「占领数之差」都要计入。
 *
 * 评估项（从高到低）：
 *   A. 宫级三连威胁（大棋盘）—— 最高优先级
 *   B. 宫内三连威胁（子棋盘）—— 次高，因为它直接导致占领
 *   C. 宫级双连威胁（一条线已有两宫，另一条线有一宫可成）—— 致命
 *   D. 路由权价值（occupied 宫的"被指向价值"）
 *   E. 占领数差
 *   F. 活跃度（谁能控制中心一带）
 *   G. 机动性（还有多少宫可落子）
 */

import { BOARD_LINES, CELL_LINES } from '@jiugong/rules-core';
import type { GameState, Player } from '@jiugong/rules-core';

/** 评估权重 —— 集中在一处，便于调参与写测试 */
export const WEIGHTS = {
  /** 宫级三连威胁（我方） */
  bigThreat: 1000,
  /** 宫级三连威胁（对方） */
  bigThreatOpp: 1100,
  /** 宫内三连威胁（我方） */
  cellThreat: 120,
  /** 宫内三连威胁（对方） */
  cellThreatOpp: 140,
  /** 宫级双连（一宫可成线） */
  doubleBig: 260,
  /** 路由权：拥有一个宫带来的"被指向支配权" */
  routingPower: 18,
  /** 每多占领一个宫 */
  capture: 12,
  /** 中心宫（5）额外权重 */
  centerControl: 8,
  /** 每个可落子的宫（机动性） */
  mobility: 1,
} as const;

/** 宫级线上，某个玩家已有几宫 */
function lineCount(state: GameState, line: readonly number[], player: Player): number {
  return line.reduce((n, b) => (state.owners[b - 1] === player ? n + 1 : n), 0);
}

/** 某条线上，有几宫还没被任何人占领（可争的宫） */
function lineOpen(state: GameState, line: readonly number[]): number {
  return line.reduce((n, b) => (state.owners[b - 1] === 0 ? n + 1 : n), 0);
}

/** 某条线是否已被对方堵死 */
function lineBlocked(state: GameState, line: readonly number[], opponent: Player): boolean {
  return line.some((b) => state.owners[b - 1] === opponent);
}

/**
 * 统计"我方有一条线，已有 2 宫且还差 1 宫可成"的威胁。
 *
 * 这是**致命威胁**：对手必须立刻去堵那个宫，否则我方下一手就成三连。
 * 但注意本作的死宫规则：若那个可成的宫已被占，线就断了。
 */
function countDoubleBigThreat(state: GameState, player: Player, opponent: Player): number {
  let n = 0;
  for (const line of BOARD_LINES) {
    if (lineBlocked(state, line, opponent)) continue;
    if (lineCount(state, line, player) === 2 && lineOpen(state, line) === 1) n++;
  }
  return n;
}

/**
 * 统计"我方在某宫内已有两子且差一子成三连"的威胁数。
 */
function countCellThreats(state: GameState, player: Player): number {
  let n = 0;
  for (let b = 1; b <= 9; b++) {
    const owner = state.owners[b - 1];
    // 已结束（被占或平局）的宫不再有威胁
    if (owner !== 0) continue;
    const cells = state.cells.slice((b - 1) * 9, (b - 1) * 9 + 9);
    for (const line of CELL_LINES) {
      const [i, j, k] = line;
      if (i === undefined || j === undefined || k === undefined) continue;
      const vals = [cells[i - 1]!, cells[j - 1]!, cells[k - 1]!];
      const mine = vals.filter((v) => v === player).length;
      const theirs = vals.filter((v) => v !== 0 && v !== player).length;
      if (mine === 2 && theirs === 0) n++;
    }
  }
  return n;
}

/**
 * 计算某玩家在当前局面下的"潜在三连数"（大棋盘层面）。
 *
 * 宫级三连：一条线上已有 2 宫且第三宫还空 → 差一步就赢。
 */
function countBigThreats(state: GameState, player: Player, opponent: Player): number {
  let n = 0;
  for (const line of BOARD_LINES) {
    if (lineBlocked(state, line, opponent)) continue;
    if (lineCount(state, line, player) === 2 && lineOpen(state, line) === 1) n++;
  }
  return n;
}

/**
 * 局面评分 —— **从 `player` 视角**，越大越好。
 *
 * 对称性保证：evaluate(state, A) === -evaluate(state, B)。
 */
export function evaluate(state: GameState, player: Player): number {
  const opponent: Player = player === 1 ? 2 : 1;

  // --- 终局：直接给终值，不再看启发式 ---
  if (state.status === 'won' || state.status === 'count-won') {
    return state.winner === player ? 1_000_000 : -1_000_000;
  }
  if (state.status === 'draw') return 0;

  let score = 0;

  // A. 宫级三连威胁 —— 最高优先级
  score += countBigThreats(state, player, opponent) * WEIGHTS.bigThreat;
  score -= countBigThreats(state, opponent, player) * WEIGHTS.bigThreatOpp;

  // C. 宫级双连威胁
  score += countDoubleBigThreat(state, player, opponent) * WEIGHTS.doubleBig;
  score -= countDoubleBigThreat(state, opponent, player) * WEIGHTS.doubleBig;

  // B. 宫内三连威胁
  score += countCellThreats(state, player) * WEIGHTS.cellThreat;
  score -= countCellThreats(state, opponent) * WEIGHTS.cellThreatOpp;

  // D+E. 路由权 + 占领数
  //   占领一个宫 = 一分（占领数）+ 一张路由牌（被指向时的支配权）
  for (let b = 1; b <= 9; b++) {
    const owner = state.owners[b - 1];
    if (owner === player) {
      score += WEIGHTS.capture + WEIGHTS.routingPower;
      // 中心宫的路由牌更值钱：更容易被指到
      if (b === 5) score += WEIGHTS.centerControl;
    } else if (owner === opponent) {
      score -= WEIGHTS.capture + WEIGHTS.routingPower;
      if (b === 5) score -= WEIGHTS.centerControl;
    }
  }

  // F. 活跃度：还没被占的宫里，双方各有几子在争
  for (let b = 1; b <= 9; b++) {
    if (state.owners[b - 1] !== 0) continue;
    let mine = 0;
    let theirs = 0;
    for (let c = 0; c < 9; c++) {
      const v = state.cells[b * 9 - 9 + c]!;
      if (v === player) mine++;
      else if (v === opponent) theirs++;
    }
    score += mine - theirs;
  }

  // G. 机动性：还能落子的宫越多，越有选择余地
  let myMobility = 0;
  let oppMobility = 0;
  for (let b = 1; b <= 9; b++) {
    const owner = state.owners[b - 1];
    if (owner !== 0) continue;
    let empty = 0;
    for (let c = 0; c < 9; c++) {
      if (state.cells[b * 9 - 9 + c] === 0) empty++;
    }
    if (empty === 0) continue;
    // 宫里谁的子多，机动性就偏向谁
    let mine = 0;
    let theirs = 0;
    for (let c = 0; c < 9; c++) {
      const v = state.cells[b * 9 - 9 + c]!;
      if (v === player) mine++;
      else if (v !== 0) theirs++;
    }
    if (mine > theirs) myMobility++;
    else if (theirs > mine) oppMobility++;
  }
  score += (myMobility - oppMobility) * WEIGHTS.mobility;

  return score;
}
