/**
 * 九宫 Plus · 房间流程（YGOMobile 式）
 *
 * 三个阶段的推进规则：
 *
 *   waiting  ──房主点开始──▶  rps  ──赢家选边──▶  playing
 *
 * 规则来源（参考 YGOMobile 的房间机制）：
 *
 *   1. **房主 = 最先进入房间的人**，可以是观战者。
 *      这一点与多数游戏不同 —— 先来的人哪怕只想看，也有权开局。
 *   2. 两位棋手都要点「准备」，房主才能开始。
 *   3. 开始后先猜拳，赢家选自己先手还是后手。
 *
 * ⚠️ 本模块只做**状态判定**，不碰网络、不碰对局动作。
 *    `GameState` 仍然只由 room.ts 的 submitAction 推进。
 */

import type { Player } from '@jiugong/rules-core';
import type { PlayerId, RoomPhase, RoomStage, RpsHand, RpsResult } from '@jiugong/protocol';

/** 房间流程的内部状态（比 RoomStage 多几个可变字段） */
export interface RoomFlow {
  phase: RoomPhase;
  /** 房主 = 最先进入的人。离开后顺延给下一个 */
  hostId: PlayerId | null;
  seat1Ready: boolean;
  seat2Ready: boolean;
  /** 本轮的出拳 */
  seat1Hand: RpsHand | null;
  seat2Hand: RpsHand | null;
  /** 上一轮谁赢（1/2），平局为 null */
  rpsWinner: Player | null;
  /** 上一轮是否平局 */
  rpsDraw: boolean;
  /** 赢家选的先手方 */
  firstPlayer: Player | null;
}

/** 新建流程状态 */
export function createFlow(hostId: PlayerId | null = null): RoomFlow {
  return {
    phase: 'waiting',
    hostId,
    seat1Ready: false,
    seat2Ready: false,
    seat1Hand: null,
    seat2Hand: null,
    rpsWinner: null,
    rpsDraw: false,
    firstPlayer: null,
  };
}

/** 石头剪刀布判定：a 是否赢 b */
export function handBeats(a: RpsHand, b: RpsHand): boolean {
  return (
    (a === 'rock' && b === 'scissors') ||
    (a === 'scissors' && b === 'paper') ||
    (a === 'paper' && b === 'rock')
  );
}

/** 导出给客户端的快照 */
export function toStage(flow: RoomFlow): RoomStage {
  const rps: RpsResult = {
    seat1: flow.seat1Hand,
    seat2: flow.seat2Hand,
    winner: flow.rpsWinner,
    draw: flow.rpsDraw,
  };
  return {
    phase: flow.phase,
    hostId: flow.hostId,
    seat1Ready: flow.seat1Ready,
    seat2Ready: flow.seat2Ready,
    rps,
    firstPlayer: flow.firstPlayer,
  };
}

/* ------------------------------------------------------------------ *
 * 操作
 * ------------------------------------------------------------------ */

export type FlowResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * 设置某人准备状态。
 *
 * 观战者没有座位，不参与准备 —— 返回失败并说明原因。
 */
export function setReady(
  flow: RoomFlow,
  seat: Player | null,
  ready: boolean,
): FlowResult {
  if (flow.phase !== 'waiting') {
    return { ok: false, reason: '对局已开始，不能再改准备状态' };
  }
  if (seat === null) {
    return { ok: false, reason: '观战者无需准备（上桌后才能准备）' };
  }
  if (seat === 1) flow.seat1Ready = ready;
  else flow.seat2Ready = ready;
  return { ok: true };
}

/**
 * 房主开始游戏。
 *
 * 三个前置条件必须同时满足：
 *   - 请求者是房主
 *   - 有两个棋手
 *   - 两位棋手都准备了
 */
export function startGame(
  flow: RoomFlow,
  requesterId: PlayerId,
  hasTwoPlayers: boolean,
): FlowResult {
  if (flow.phase !== 'waiting') {
    return { ok: false, reason: '对局已开始' };
  }
  if (flow.hostId !== requesterId) {
    return { ok: false, reason: '只有房主能开始游戏' };
  }
  if (!hasTwoPlayers) {
    return { ok: false, reason: '需要两位棋手才能开始' };
  }
  if (!flow.seat1Ready || !flow.seat2Ready) {
    return { ok: false, reason: '还有棋手没准备' };
  }

  flow.phase = 'rps';
  // 新一轮猜拳，清掉上轮结果
  flow.seat1Hand = null;
  flow.seat2Hand = null;
  flow.rpsWinner = null;
  flow.rpsDraw = false;
  flow.firstPlayer = null;
  return { ok: true };
}

/**
 * 出拳。
 *
 * 双方都出齐后判定：
 *   - 有胜负 → 记录 winner，等赢家选边
 *   - 平局   → 清空出拳，重来一轮（`rpsDraw: true` 让客户端提示）
 */
export function submitHand(flow: RoomFlow, seat: Player | null, hand: RpsHand): FlowResult {
  if (flow.phase !== 'rps') {
    return { ok: false, reason: '现在不是猜拳阶段' };
  }
  if (seat === null) {
    return { ok: false, reason: '观战者不能猜拳' };
  }

  if (seat === 1) flow.seat1Hand = hand;
  else flow.seat2Hand = hand;

  // 已分出胜负，不再重复判定（等赢家选边）
  if (flow.rpsWinner !== null) return { ok: true };

  if (flow.seat1Hand !== null && flow.seat2Hand !== null) {
    if (flow.seat1Hand === flow.seat2Hand) {
      // 平局：标记后清空，双方重出
      flow.rpsDraw = true;
      flow.seat1Hand = null;
      flow.seat2Hand = null;
    } else {
      flow.rpsDraw = false;
      flow.rpsWinner = handBeats(flow.seat1Hand, flow.seat2Hand) ? 1 : 2;
    }
  }

  return { ok: true };
}

/**
 * 猜拳赢家选先后手。选完即进入 playing。
 */
export function chooseSide(
  flow: RoomFlow,
  seat: Player | null,
  side: 'first' | 'second',
): FlowResult {
  if (flow.phase !== 'rps') {
    return { ok: false, reason: '现在不是选先后手阶段' };
  }
  if (seat === null) {
    return { ok: false, reason: '观战者不能选先后手' };
  }
  if (flow.rpsWinner === null) {
    return { ok: false, reason: '猜拳还没分出胜负' };
  }
  if (flow.rpsWinner !== seat) {
    return { ok: false, reason: '只有猜拳赢家能选先后手' };
  }

  // side 是「我自己」先手还是后手，换算成座位号
  flow.firstPlayer = side === 'first' ? seat : seat === 1 ? 2 : 1;
  flow.phase = 'playing';
  return { ok: true };
}

/**
 * 一局打完后，把房间退回「等待开始」。
 *
 * ## 为什么需要
 *
 * 对局自然结束时 `phase` 还是 `playing` —— 界面停在棋盘（结算界面）。
 * 玩家点「退出」后应该回到房间，而不是被踢回加入表单：
 * 两个人刚打完，最自然的下一步是「再来一局」。
 *
 * ## 与 onSeatChange / onLeave 的区别
 *
 * 那两者是**被动**回退（有人换座、有人走了）。
 * 这个是**主动**的：对局正常结束，双方都还在，只是要把房间复位。
 *
 * ## 只复位阶段，不动座位与观战
 *
 * 座位、观战名册保持不变 —— 下一局还是这批人。
 * 准备状态清零（要重新确认「我准备好了」）。
 */
export function backToWaiting(flow: RoomFlow): { ok: true } | { ok: false; reason: string } {
  if (flow.phase !== 'playing') {
    return { ok: false, reason: '当前不在对局中' };
  }

  flow.phase = 'waiting';
  flow.seat1Ready = false;
  flow.seat2Ready = false;
  flow.seat1Hand = null;
  flow.seat2Hand = null;
  flow.rpsWinner = null;
  flow.rpsDraw = false;
  flow.firstPlayer = null;
  return { ok: true };
}

/**
 * 有人离开房间时的处理。
 *
 * 三种情况：
 *   - 房主走了 → 顺延给下一个还在的人
 *   - 棋手走了 → 回到 waiting（对局作废，重新准备）
 *   - 观战者走了 → 不影响阶段
 *
 * @param remaining 还留在房间里的所有 id（座位 + 观战），按进入顺序
 */
export function onLeave(
  flow: RoomFlow,
  leftId: PlayerId,
  leftSeat: Player | null,
  remaining: readonly PlayerId[],
): void {
  if (leftSeat === 1) flow.seat1Ready = false;
  if (leftSeat === 2) flow.seat2Ready = false;

  // 房主顺延
  if (flow.hostId === leftId) {
    flow.hostId = remaining.length > 0 ? (remaining[0] ?? null) : null;
  }

  /*
   * 棋手在对局中途离开 → 退回 waiting。
   *
   * 不这么做的话，剩下那个人会对着一局永远无法继续的棋。
   * 观战者离开不影响，所以只在 leftSeat !== null 时回退。
   */
  if (leftSeat !== null && flow.phase !== 'waiting') {
    flow.phase = 'waiting';
    flow.seat1Hand = null;
    flow.seat2Hand = null;
    flow.rpsWinner = null;
    flow.rpsDraw = false;
    flow.firstPlayer = null;
    flow.seat1Ready = false;
    flow.seat2Ready = false;
  }
}

/** 换人上桌 / 离桌后，准备状态要跟着清（新坐下的人默认没准备） */
export function onSeatChange(flow: RoomFlow, seat: Player): void {
  if (seat === 1) flow.seat1Ready = false;
  else flow.seat2Ready = false;

  // 座位变了，猜拳与选边作废
  if (flow.phase === 'rps' || flow.phase === 'playing') {
    flow.phase = 'waiting';
    flow.seat1Hand = null;
    flow.seat2Hand = null;
    flow.rpsWinner = null;
    flow.rpsDraw = false;
    flow.firstPlayer = null;
    flow.seat1Ready = false;
    flow.seat2Ready = false;
  }
}
