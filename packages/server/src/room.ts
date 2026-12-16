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
import { createFlow, onLeave, onSeatChange } from './flow.js';
import type { RoomFlow } from './flow.js';

/** 房间里的一个座位 */
export interface Seat {
  readonly playerId: PlayerId;
  /** 显示名。可写 —— 玩家重连时可能改昵称 */
  name: string;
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
  /**
   * 房间流程（YGOMobile 式：等人 → 准备 → 猜拳 → 对局）。
   *
   * 与 `state` 的关系：`state` 是**棋局**，`flow` 是**房间**。
   * 两者独立 —— 棋局没开始时 state 停在初始局面，但 flow 可能在 rps 阶段。
   */
  readonly flow: RoomFlow;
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
    flow: createFlow(),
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

/* ------------------------------------------------------------------ *
 * 房间成员机制（YGOMobile 式）
 *
 * 与旧的「join 时一次性定身份」不同，这里是**动态座位**：
 *   - 进房时声明意图（想打 / 只想看）
 *   - 想打但满座 → 自动转观战，不把人挡在门外
 *   - 观战者看到空座可以随时上桌
 *   - 坐着的人可以让出座位观战（换人接手）
 *
 * 为什么这样设计：房号机制下，玩家是先连着房间再决定干什么的。
 * 若在 join 时就固定身份，满座的人只能重连 —— 体验很差。
 * ------------------------------------------------------------------ */

/** 进入房间的意图（与 protocol 的 JoinRole 对应，这里不依赖 protocol 类型） */
export type EnterIntent = 'play' | 'spectate';

/** 实际被分配的角色 */
export type Role = 'seat1' | 'seat2' | 'spectator';

/** 进房结果 */
export type EnterResult =
  | { readonly ok: true; readonly role: Role; readonly seat: Player | 0; readonly downgraded: boolean }
  | { readonly ok: false; readonly reason: string };

/** 查某人在房间里的角色 */
export function roleOf(room: Room, playerId: PlayerId): Role | null {
  if (room.seat1?.playerId === playerId) return 'seat1';
  if (room.seat2?.playerId === playerId) return 'seat2';
  if (room.spectators.has(playerId)) return 'spectator';
  return null;
}

/** 空座号；满座返回 null */
export function freeSeat(room: Room): Player | null {
  if (!room.seat1) return 1;
  if (!room.seat2) return 2;
  return null;
}

/** 座位上的名字（没有则 null） */
export function seatName(room: Room, seat: Player): string | null {
  const s = seat === 1 ? room.seat1 : room.seat2;
  return s ? s.name || s.playerId : null;
}

/** 从座位名册里移除某人（不动观战名册） */
function vacateSeat(room: Room, playerId: PlayerId): void {
  if (room.seat1?.playerId === playerId) room.seat1 = null;
  if (room.seat2?.playerId === playerId) room.seat2 = null;
}

/**
 * 进入房间。
 *
 * 规则：
 *   1. 已在房间里 → 保持原角色（幂等），除非意图是 `spectate` 而当前坐着
 *   2. 想打 + 有空座 → 坐下
 *   3. 想打 + 满座 → **降级为观战**（`downgraded: true`，客户端据此提示）
 *   4. 只想看 → 观战
 *
 * @param maxSpectators 观战上限，0 = 不限
 */
export function enterRoom(
  room: Room,
  playerId: PlayerId,
  name = '',
  intent: EnterIntent = 'play',
  maxSpectators = 0,
): EnterResult {
  const current = roleOf(room, playerId);

  // 已经在房间里：幂等，但允许「坐着的人想观战」这种降级
  if (current !== null) {
    if (intent === 'spectate' && current !== 'spectator') {
      return standUp(room, playerId, maxSpectators);
    }
    // 更新名字（玩家可能改了昵称）
    const seat = seatOf(room, playerId);
    if (seat !== null) {
      const s = seat === 1 ? room.seat1 : room.seat2;
      if (s && name) s.name = name;
      return { ok: true, role: current, seat, downgraded: false };
    }
    const spec = room.spectators.get(playerId);
    if (spec && name) spec.name = name;
    return { ok: true, role: current, seat: 0, downgraded: false };
  }

  /*
   * 新成员：**第一个进来的人当房主**。
   *
   * 房主可能是观战者 —— 这与 YGOMobile 一致：
   * 谁先开的房谁说了算，不看他想不想上桌。
   */
  const isFirst = !hasMembers(room);

  // 新成员
  if (intent === 'play') {
    const seat = freeSeat(room);
    if (seat !== null) {
      if (seat === 1) room.seat1 = { playerId, name, online: true };
      else room.seat2 = { playerId, name, online: true };
      if (isFirst) room.flow.hostId = playerId;
      return { ok: true, role: seat === 1 ? 'seat1' : 'seat2', seat, downgraded: false };
    }
    // 满座 → 降级观战
    const r = joinAsSpectator(room, playerId, name, maxSpectators);
    if (!r.ok) return { ok: false, reason: r.reason };
    if (isFirst) room.flow.hostId = playerId;
    return { ok: true, role: 'spectator', seat: 0, downgraded: true };
  }

  // 只想看
  const r = joinAsSpectator(room, playerId, name, maxSpectators);
  if (!r.ok) return { ok: false, reason: r.reason };
  if (isFirst) room.flow.hostId = playerId;
  return { ok: true, role: 'spectator', seat: 0, downgraded: false };
}

/**
 * 上桌：观战者 → 空座。
 *
 * 满座时拒绝 —— 不抢别人的位置。
 */
export function sitDown(
  room: Room,
  playerId: PlayerId,
  maxSpectators = 0,
): EnterResult {
  const current = roleOf(room, playerId);
  if (current === null) {
    // 不在房间里，按新成员处理
    return enterRoom(room, playerId, '', 'play', maxSpectators);
  }
  if (current !== 'spectator') {
    // 已坐着：幂等返回
    return { ok: true, role: current, seat: seatOf(room, playerId) ?? 0, downgraded: false };
  }

  /*
   * ⚠️ 猜拳 / 对局中途**不能上桌**。
   *
   * 开局后那两个棋手是「已经确定下这盘棋的人」——
   * 中途换人进来会毁掉猜拳定下的先后手，也等于把原来的人踢出局。
   * 等待阶段（waiting）才允许上桌。
   */
  if (room.flow.phase !== 'waiting') {
    return { ok: false, reason: '对局已开始，等这盘结束再上桌' };
  }

  const seat = freeSeat(room);
  if (seat === null) {
    return { ok: false, reason: '座位已满，请等人离桌' };
  }

  const name = room.spectators.get(playerId)?.name ?? '';
  room.spectators.delete(playerId);
  if (seat === 1) room.seat1 = { playerId, name, online: true };
  else room.seat2 = { playerId, name, online: true };

  /*
   * 座位变了 → 准备状态与猜拳结果作废。
   *
   * 为什么：新坐下的人默认没准备，而如果对局已经开始，
   * 换人接手会让「谁先手」的约定失效（他可能不是猜拳赢家）。
   */
  onSeatChange(room.flow, seat);

  return { ok: true, role: seat === 1 ? 'seat1' : 'seat2', seat, downgraded: false };
}

/**
 * 离桌：座位 → 观战。
 *
 * 对局进行中允许（换人接手），但座位会空出来给别人上桌。
 */
export function standUp(
  room: Room,
  playerId: PlayerId,
  maxSpectators = 0,
): EnterResult {
  const current = roleOf(room, playerId);
  if (current === null) {
    return { ok: false, reason: '你不在这个房间里' };
  }
  if (current === 'spectator') {
    return { ok: true, role: 'spectator', seat: 0, downgraded: false };
  }

  /*
   * ⚠️ 猜拳 / 对局中途**不能离桌**。
   *
   * 理由与 sitDown 对称：那个座位是「已经确定下这盘棋」的位置，
   * 中途让出来会让对手面对一盘无法继续的棋。
   * 想退可以点「离开房间」（整局作废）。
   */
  if (room.flow.phase !== 'waiting') {
    return { ok: false, reason: '对局已开始，不能中途离桌' };
  }

  // 观战上限检查：别因为离桌把人挤出房间
  if (maxSpectators > 0 && room.spectators.size >= maxSpectators) {
    return { ok: false, reason: `观战人数已满（上限 ${maxSpectators} 人），无法离桌` };
  }

  const name = (current === 'seat1' ? room.seat1 : room.seat2)?.name ?? '';
  const leftSeat: Player = current === 'seat1' ? 1 : 2;

  vacateSeat(room, playerId);
  room.spectators.set(playerId, { playerId, name, online: true });

  /*
   * 离桌 → 该座位准备状态清空；若在对局中，整局退回 waiting。
   *
   * 用 onSeatChange 而不是 onLeave：他还在房间里看，房主身份不该顺延。
   */
  onSeatChange(room.flow, leftSeat);

  return { ok: true, role: 'spectator', seat: 0, downgraded: false };
}

/** 彻底离开房间（座位与观战都移除） */
export function leaveRoom(room: Room, playerId: PlayerId): void {
  const leftSeat = seatOf(room, playerId);

  vacateSeat(room, playerId);
  room.spectators.delete(playerId);

  // 剩下的成员（按座位优先、观战在后的顺序），用于房主顺延
  const remaining: PlayerId[] = [];
  if (room.seat1) remaining.push(room.seat1.playerId);
  if (room.seat2) remaining.push(room.seat2.playerId);
  for (const id of room.spectators.keys()) remaining.push(id);

  onLeave(room.flow, playerId, leftSeat, remaining);
}

/** 房间里还有没有人 */
export function hasMembers(room: Room): boolean {
  return room.seat1 !== null || room.seat2 !== null || room.spectators.size > 0;
}

/** 房间里是否还有**在线**成员 */
export function hasOnlineMembers(room: Room): boolean {
  if (room.seat1?.online) return true;
  if (room.seat2?.online) return true;
  for (const s of room.spectators.values()) if (s.online) return true;
  return false;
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
