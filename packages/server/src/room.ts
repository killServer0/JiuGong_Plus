/**
 * 九宫 Plus · 权威对局房间
 *
 * 服务器权威：只有服务器能改变对局状态。
 *
 * 每个房间维护：
 *   - 完整动作流（事件溯源）
 *   - 由动作流复算出的权威状态
 *
 * 客户端提交动作 → 服务器校验 → 应用 → 广播新动作 + 新快照。
 * 客户端用同一份 rules-core 复算校验（见 @jiugong/protocol 的 replayAndVerify）。
 */

import { applyAction, createInitialState } from '@jiugong/rules-core';
import type { Action, GameState, Player } from '@jiugong/rules-core';
import type { PlayerId, RecordedAction, RoomId } from '@jiugong/protocol';

/** 房间里的一个座位 */
export interface Seat {
  readonly playerId: PlayerId;
  readonly name: string;
  /** 当前在线 */
  online: boolean;
}

/** 房间状态 */
export interface Room {
  readonly roomId: RoomId;
  seat1: Seat | null;
  seat2: Seat | null;
  /** 完整动作流（事件溯源） */
  readonly actions: RecordedAction[];
  /** 权威状态（由动作流复算） */
  state: GameState;
  /** 下一个动作的序号 */
  nextSeq: number;
}

/** 处理结果 */
export type RoomResult =
  | { readonly ok: true; readonly action: RecordedAction; readonly state: GameState }
  | { readonly ok: false; readonly reason: string };

/** 创建房间 */
export function createRoom(roomId: RoomId): Room {
  return {
    roomId,
    seat1: null,
    seat2: null,
    actions: [],
    state: createInitialState(),
    nextSeq: 0,
  };
}

/** 某玩家在房间里的座位（1 或 2）；不在房间返回 null */
export function seatOf(room: Room, playerId: PlayerId): Player | null {
  if (room.seat1?.playerId === playerId) return 1;
  if (room.seat2?.playerId === playerId) return 2;
  return null;
}

/** 玩家入座 */
export function joinRoom(room: Room, playerId: PlayerId, name = ''): Player {
  const existing = seatOf(room, playerId);
  if (existing !== null) return existing;

  if (!room.seat1) {
    room.seat1 = { playerId, name, online: true };
    return 1;
  }
  if (!room.seat2) {
    room.seat2 = { playerId, name, online: true };
    return 2;
  }
  throw new Error('房间已满');
}

/** 玩家离线 / 在线 */
export function setOnline(room: Room, playerId: PlayerId, online: boolean): void {
  if (room.seat1?.playerId === playerId) room.seat1.online = online;
  if (room.seat2?.playerId === playerId) room.seat2.online = online;
}

/**
 * 提交一个动作。
 *
 * 校验顺序：
 *   1. 玩家在房间里
 *   2. 对局未结束
 *   3. **动作的决策方是这位玩家** —— 关键：本作的决策方可能是对手
 *      （死宫重定向时由占领者指定），不能只看 turn
 *   4. 内核接受这个动作
 */
export function submitAction(
  room: Room,
  playerId: PlayerId,
  action: Action,
): RoomResult {
  const seat = seatOf(room, playerId);
  if (seat === null) {
    return { ok: false, reason: '你不在这个房间里' };
  }
  if (room.state.status !== 'playing') {
    return { ok: false, reason: '对局已结束' };
  }

  // 决策方校验：可能是行棋方，也可能是死宫重定向时的占领者
  const decider = room.state.chooser !== 0 ? room.state.chooser : room.state.turn;
  if (decider !== seat) {
    return { ok: false, reason: '现在不是你的决策回合' };
  }

  try {
    const result = applyAction(room.state, action);
    const recorded: RecordedAction = { seq: room.nextSeq, action, by: seat };
    room.nextSeq++;
    room.actions.push(recorded);
    room.state = result.state;
    return { ok: true, action: recorded, state: room.state };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : '动作非法' };
  }
}

/** 从某个序号开始的动作（断线重连用） */
export function actionsSince(room: Room, sinceSeq: number): RecordedAction[] {
  return room.actions.filter((a) => a.seq >= sinceSeq);
}

/** 房间摘要 */
export function roomSummary(room: Room) {
  return {
    roomId: room.roomId,
    seat1: room.seat1?.playerId ?? null,
    seat2: room.seat2?.playerId ?? null,
    actionCount: room.actions.length,
    status: room.state.status,
  };
}
