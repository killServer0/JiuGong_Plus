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
  /**
   * 观战者。
   *
   * 不占座位、不能提交动作，只接收广播。
   * 用 Map 而不是数组：重复加入要幂等（同一个 id 只留一条），
   * 离开时要按 id 精确删除。
   */
  readonly spectators: Map<PlayerId, Seat>;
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
    spectators: new Map(),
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

/**
 * 以观战者身份加入。
 *
 * 与入座的区别：
 *   - 不占座位（座位满了也能进）
 *   - 不能提交动作（submitAction 会拒绝）
 *   - 仍然接收全部广播，因此能看到完整对局
 *
 * 幂等：同一个 id 重复加入只保留一条。
 *
 * @param maxSpectators 观战者上限。传 0 表示**不限**。
 */
export type JoinSpectatorResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export function joinAsSpectator(
  room: Room,
  playerId: PlayerId,
  name = '',
  maxSpectators = 0,
): JoinSpectatorResult {
  // 已经在观战名册里 —— 幂等，直接成功
  if (room.spectators.has(playerId)) return { ok: true };

  /*
   * ⚠️ **先查名额，再让座**。
   *
   * 顺序反了会出现「两头空」：座位已经让出，却因为名额满被拒，
   * 这个人既不是玩家也不是观战者，等于被踢出了房间。
   */
  if (maxSpectators > 0 && room.spectators.size >= maxSpectators) {
    return { ok: false, reason: `观战人数已满（上限 ${maxSpectators} 人）` };
  }

  /*
   * 若这个人已经占了座位，要先**让出座位**再当观战者。
   *
   * 为什么会有这种请求：界面上「切到联机模式」和「勾选观战」是两个独立动作，
   * 前者会先用普通身份连一次（占座），后者再以观战者身份重连。
   * 如果这里直接 return，第一次占的座位就一直留着 —— 观战者反而成了玩家。
   */
  if (room.seat1?.playerId === playerId) room.seat1 = null;
  if (room.seat2?.playerId === playerId) room.seat2 = null;

  room.spectators.set(playerId, { playerId, name, online: true });
  return { ok: true };
}

/** 观战者离开 */
export function leaveSpectator(room: Room, playerId: PlayerId): void {
  room.spectators.delete(playerId);
}

/** 观战者是否在房间里 */
export function isSpectator(room: Room, playerId: PlayerId): boolean {
  return room.spectators.has(playerId);
}

/** 当前观战者 id 列表 */
export function spectatorIds(room: Room): PlayerId[] {
  return [...room.spectators.keys()];
}

/**
 * 观战者显示名（与 `spectatorIds` 同序）。
 *
 * 没有设置名字时回退到 id —— 界面上总比显示空白好。
 */
export function spectatorNames(room: Room): string[] {
  return [...room.spectators.values()].map((s) => s.name || s.playerId);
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

/** 玩家离线 / 在线（含观战者） */
export function setOnline(room: Room, playerId: PlayerId, online: boolean): void {
  if (room.seat1?.playerId === playerId) room.seat1.online = online;
  if (room.seat2?.playerId === playerId) room.seat2.online = online;
  const spec = room.spectators.get(playerId);
  if (spec) spec.online = online;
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
    // 区分「观战者」与「根本不在房间」—— 前者是合法身份，只是不能下棋
    if (room.spectators.has(playerId)) {
      return { ok: false, reason: '观战者不能落子' };
    }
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
    spectatorCount: room.spectators.size,
    actionCount: room.actions.length,
    status: room.state.status,
  };
}
