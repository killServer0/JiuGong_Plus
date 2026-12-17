/**
 * 九宫 Plus · 联机消息协议
 *
 * 设计原则：**事件溯源 + 确定性重放**
 *
 * 服务器权威执行内核，产生一串**动作**（action）；客户端拿到动作流后
 * 用**同一份** rules-core 独立复算，得到的状态必须与服务器一致。
 * 一致即说明两端实现没问题；不一致即说明有 bug 或有人作弊。
 *
 * 消息类型：
 *   客户端 → 服务器
 *     join      加入对局
 *     action    提交一个动作（落子 / 指定）
 *     resync    请求全量重放（断线重连）
 *     leave     离开
 *
 *   服务器 → 客户端
 *     welcome   加入成功，附带房间信息与当前快照
 *     state     状态更新（动作流 + 快照）
 *     rejected  动作被拒（非法 / 轮次不对）
 *     error     错误
 *     opponent  对手状态变化（在线/离线/行动）
 */

import type { Action, GameState, Player } from '@jiugong/rules-core';

/** 协议版本 —— 不匹配时拒绝连接 */
export const PROTOCOL_VERSION = 1;

/** 玩家标识 */
export type PlayerId = string;

/** 房间标识 */
export type RoomId = string;

/**
 * 入房意图。
 *
 * 与 `RoomRole` 的区别：意图是「我想干什么」，角色是「实际被分到什么」。
 * 满座时 `role: 'play'` 会被降级成 `'spectate'`。
 */
export type JoinRole = 'play' | 'spectate';

/** 在房间里的实际角色 */
export type RoomRole = 'seat1' | 'seat2' | 'spectator';

/* ------------------------------------------------------------------ *
 * 客户端 → 服务器
 * ------------------------------------------------------------------ */

/**
 * 房间阶段。
 *
 * 从 YGOMobile 借来的流程：
 *   waiting  等人进房 → 各自准备
 *   rps      猜拳定先后手
 *   playing  正式下棋
 *
 * ⚠️ 三个阶段都**只广播快照**，客户端不本地推进阶段 ——
 * 与对局状态一样，服务器权威。
 */
export type RoomPhase = 'waiting' | 'rps' | 'playing';

/** 猜拳手势 */
export type RpsHand = 'rock' | 'scissors' | 'paper';

/** 猜拳结果 */
export interface RpsResult {
  /** 双方出的什么（可能一方还没出，此时为 null） */
  readonly seat1: RpsHand | null;
  readonly seat2: RpsHand | null;
  /** 上一轮谁赢了（1 / 2）；平局或未分出时 null */
  readonly winner: Player | null;
  /** 是否平局 */
  readonly draw: boolean;
}

/** 房间流程的完整快照（随 `seats` 消息一起下发） */
export interface RoomStage {
  readonly phase: RoomPhase;
  /** 房主 = 最先进入房间的人（可能是观战者） */
  readonly hostId: PlayerId | null;
  readonly seat1Ready: boolean;
  readonly seat2Ready: boolean;
  /** 猜拳状态 */
  readonly rps: RpsResult;
  /** 猜拳赢家选了哪边（选定后才进入 playing） */
  readonly firstPlayer: Player | null;
}

export type ClientMessage =
  | {
      readonly type: 'join';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
      readonly name?: string;
      /**
       * 入房意图。
       *
       * - `'play'`（默认）：想上桌。有空座就坐下，**满了自动转观战**。
       * - `'spectate'`：只想看，不占座。
       *
       * 省略时按 `'play'` 处理 —— 符合「进来就想打」的直觉，
       * 且满员后自动转观战，不会把人挡在门外。
       */
      readonly role?: JoinRole;
      /**
       * 旧字段，等价于 `role: 'spectate'`。
       *
       * 保留是为了兼容上一版客户端；两者同时给时 `role` 优先。
       */
      readonly spectator?: boolean;
    }
  | {
      /**
       * 上桌：从观战切到空座。
       *
       * 只在**有空座**且自己还在房间里时有效。满座会被拒（reason 说明原因）。
       */
      readonly type: 'sit';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
    }
  | {
      /**
       * 离桌：从座位转回观战。
       *
       * 对局进行中允许（换人接手），但会记录到日志。
       */
      readonly type: 'stand';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
    }
  | { readonly type: 'action'; readonly roomId: RoomId; readonly seq: number; readonly action: Action }
  | { readonly type: 'resync'; readonly roomId: RoomId; readonly sinceSeq: number }
  | { readonly type: 'leave'; readonly roomId: RoomId }
  /*
   * ---------------- YGOMobile 式房间流程 ----------------
   *
   * 房间有三个阶段（见 RoomPhase）：
   *   waiting  → 等人进房、各自点「准备」
   *   rps      → 猜拳定先后手
   *   playing  → 正式下棋
   *
   * 只有 playing 阶段接受 `action`；其余阶段提交动作会被拒。
   */
  | {
      /**
       * 准备 / 取消准备。
       *
       * YGOMobile 的规则：**两位棋手都准备后**房主才能点开始。
       * 观战者不参与准备（他们不上桌）。
       */
      readonly type: 'ready';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
      readonly ready: boolean;
    }
  | {
      /**
       * 房主开始游戏。
       *
       * 房主 = **最先进入房间的人**（可能是观战者，与 YGOMobile 一致）。
       * 服务器会校验：
       *   - 请求者确实是房主
       *   - 房间里有两个棋手
       *   - 两位棋手都已准备
       */
      readonly type: 'start-game';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
    }
  | {
      /**
       * 猜拳出拳（石头 / 剪刀 / 布）。
       *
       * 双方都出拳后由服务器判定胜负；平局则自动重来一轮。
       */
      readonly type: 'rps';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
      readonly hand: RpsHand;
    }
  | {
      /**
       * 猜拳赢家选先后手。
       *
       * 只有猜拳赢家能发，且只在 `rps` 阶段有效。
       */
      readonly type: 'choose-side';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
      /** `'first'` = 我先手；`'second'` = 我后手 */
      readonly side: 'first' | 'second';
    }
  | {
      /**
       * 对局结束后回到房间（结算界面点「退出」时发）。
       *
       * 与「离开房间」的区别：
       *   - `leave` 断开连接，房间可能被回收
       *   - `back-to-room` **留在房间里**，只把阶段退回 waiting，
       *     双方都还在座位上，可以直接再来一局
       *
       * 只在 `playing` 且对局已结束时有效。
       */
      readonly type: 'back-to-room';
      readonly roomId: RoomId;
      readonly playerId: PlayerId;
    };

/* ------------------------------------------------------------------ *
 * 服务器 → 客户端
 * ------------------------------------------------------------------ */

/** 房间信息 */
export interface RoomInfo {
  readonly roomId: RoomId;
  /** 座位 1 的玩家 */
  readonly seat1: PlayerId | null;
  /** 座位 2 的玩家 */
  readonly seat2: PlayerId | null;
  /**
   * 你是哪个座位。
   *
   * **观战者为 0** —— 用 0 而不是 null，因为 Player 类型是 1|2，
   * 这里放宽为 0|Player，调用方必须先判断 `yourSeat !== 0` 才能当玩家用。
   */
  readonly yourSeat: Player | 0;
  /**
   * 你的实际角色。
   *
   * `'spectator'` 时说明没坐上（可能是主动观战，也可能是座位满了被降级）。
   * 用它而不是靠 `yourSeat === 0` 推断，是为了让客户端能区分
   * 「想上桌但满员」与「本来就想观战」。
   */
  readonly yourRole?: RoomRole;
  /**
   * 是否因座位已满被降级为观战。
   *
   * **由服务器判定**，客户端不要自己推断 ——
   * 「入房意图 vs 实际角色」的推断在重连、重复 join 等情况下容易错。
   */
  readonly downgraded?: boolean;
  /** 座位 1 的显示名 */
  readonly seat1Name?: string | null;
  /** 座位 2 的显示名 */
  readonly seat2Name?: string | null;
  /** 当前观战者 id 列表（不含自己时也会包含他人） */
  readonly spectators: readonly PlayerId[];
  /** 观战者显示名（与 `spectators` 同序，可选） */
  readonly spectatorNames?: readonly string[];
}

/** 观战者座位常量 —— 比魔法数字 0 更可读 */
export const SPECTATOR_SEAT = 0;

export type ServerMessage =
  | {
      readonly type: 'welcome';
      readonly protocolVersion: number;
      readonly room: RoomInfo;
      /** 完整动作流（从开局到现在） */
      readonly actions: readonly RecordedAction[];
      /** 当前权威状态快照 */
      readonly snapshot: GameState;
    }
  | {
      readonly type: 'state';
      readonly roomId: RoomId;
      /** 本次新增的动作 */
      readonly actions: readonly RecordedAction[];
      /** 最新权威快照 */
      readonly snapshot: GameState;
    }
  | {
      readonly type: 'rejected';
      readonly seq: number;
      readonly reason: string;
      /** 拒绝时的权威快照，客户端应回退到这里 */
      readonly snapshot: GameState;
    }
  | { readonly type: 'error'; readonly message: string }
  | {
      readonly type: 'opponent';
      readonly playerId: PlayerId;
      readonly online: boolean;
    }
  | {
      /**
       * 观战者名册变化。
       *
       * 单独一条消息，而不是塞进 `state`：
       * 观战者进出与对局状态无关，混在一起会让客户端误以为局面变了。
       */
      readonly type: 'seats';
      readonly roomId: RoomId;
      /**
       * 座位与观战名册的完整快照。
       *
       * 座位变化（上桌/离桌/被挤下）比单纯的人数变化更重要 ——
       * 客户端要据此判断「我现在能不能上桌」，所以单独一条消息。
       */
      readonly seat1: PlayerId | null;
      readonly seat2: PlayerId | null;
      readonly seat1Name?: string | null;
      readonly seat2Name?: string | null;
      readonly spectators: readonly PlayerId[];
      readonly spectatorNames?: readonly string[];
      /**
       * 房间流程快照（阶段 / 房主 / 准备状态 / 猜拳）。
       *
       * 可选：老客户端不读它也能工作，只是看不到准备与猜拳界面。
       */
      readonly stage?: RoomStage;
    }
  | {
      readonly type: 'spectators';
      readonly roomId: RoomId;
      /** 观战者 id 列表（保持兼容） */
      readonly spectators: readonly PlayerId[];
      /**
       * 观战者显示名（与 `spectators` 同序）。
       *
       * 单独给一份而不是把 `spectators` 改成对象数组：
       * 前者是破坏性改动，会让旧客户端解析失败；加字段则是向后兼容的。
       */
      readonly names?: readonly string[];
    };

/** 观战者条目（服务器内部与 welcome 用） */
export interface SpectatorInfo {
  readonly playerId: PlayerId;
  readonly name: string;
}

/** 带序号的动作（重放时按 seq 顺序应用） */
export interface RecordedAction {
  readonly seq: number;
  readonly action: Action;
  /** 谁走的（用于校验） */
  readonly by: Player;
}

/* ------------------------------------------------------------------ *
 * 编解码
 *
 * 用 JSON —— 简单、可读、跨语言无歧义。
 * 内网对战的消息量很小（每局几十条），JSON 的开销可以忽略。
 * 若将来要做公网低延迟，可换成二进制，但那是另一回事。
 * ------------------------------------------------------------------ */

/** 序列化 */
export function encode(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}

/** 反序列化客户端消息；非法则抛错 */
export function decodeClient(raw: string): ClientMessage {
  const parsed: unknown = JSON.parse(raw);
  if (!isClientMessage(parsed)) {
    throw new Error(`非法的客户端消息：${raw.slice(0, 120)}`);
  }
  return parsed;
}

/** 反序列化服务器消息；非法则抛错 */
export function decodeServer(raw: string): ServerMessage {
  const parsed: unknown = JSON.parse(raw);
  if (!isServerMessage(parsed)) {
    throw new Error(`非法的服务器消息：${raw.slice(0, 120)}`);
  }
  return parsed;
}

/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isAction(v: unknown): v is Action {
  if (!isRecord(v)) return false;
  if (v['type'] === 'drop') {
    return (
      typeof v['board'] === 'number' &&
      typeof v['cell'] === 'number' &&
      v['board'] >= 1 &&
      v['board'] <= 9 &&
      v['cell'] >= 1 &&
      v['cell'] <= 9
    );
  }
  if (v['type'] === 'designate') {
    return (
      typeof v['board'] === 'number' &&
      typeof v['player'] === 'number' &&
      v['board'] >= 1 &&
      v['board'] <= 9 &&
      (v['player'] === 1 || v['player'] === 2)
    );
  }
  return false;
}

export function isClientMessage(v: unknown): v is ClientMessage {
  if (!isRecord(v)) return false;
  switch (v['type']) {
    case 'join': {
      if (typeof v['roomId'] !== 'string' || typeof v['playerId'] !== 'string') return false;
      // role 可省略；给了就必须是合法枚举
      const role = v['role'];
      if (role !== undefined && role !== 'play' && role !== 'spectate') return false;
      // spectator 可省略；给了就必须是布尔
      const spec = v['spectator'];
      return spec === undefined || typeof spec === 'boolean';
    }
    case 'sit':
    case 'stand':
      return typeof v['roomId'] === 'string' && typeof v['playerId'] === 'string';
    case 'action':
      return (
        typeof v['roomId'] === 'string' &&
        typeof v['seq'] === 'number' &&
        isAction(v['action'])
      );
    case 'resync':
      return typeof v['roomId'] === 'string' && typeof v['sinceSeq'] === 'number';
    case 'leave':
      return typeof v['roomId'] === 'string';
    /*
     * YGOMobile 式房间流程的四条消息。
     *
     * ⚠️ 这个函数是**白名单**：不认识的 type 直接 false，
     * 导致消息被 decodeClient 判为非法、服务端静默丢弃。
     * 新增消息类型必须在这里同步加一份校验 ——
     * 否则会出现「前端发了、服务端没收到、也不报错」的诡异情况。
     */
    case 'ready':
      return (
        typeof v['roomId'] === 'string' &&
        typeof v['playerId'] === 'string' &&
        typeof v['ready'] === 'boolean'
      );
    case 'start-game':
      return typeof v['roomId'] === 'string' && typeof v['playerId'] === 'string';
    case 'rps': {
      if (typeof v['roomId'] !== 'string' || typeof v['playerId'] !== 'string') return false;
      const h = v['hand'];
      return h === 'rock' || h === 'scissors' || h === 'paper';
    }
    case 'choose-side': {
      if (typeof v['roomId'] !== 'string' || typeof v['playerId'] !== 'string') return false;
      const s = v['side'];
      return s === 'first' || s === 'second';
    }
    case 'back-to-room':
      return typeof v['roomId'] === 'string' && typeof v['playerId'] === 'string';
    default:
      return false;
  }
}

export function isServerMessage(v: unknown): v is ServerMessage {
  if (!isRecord(v)) return false;
  switch (v['type']) {
    case 'welcome':
      return (
        typeof v['protocolVersion'] === 'number' &&
        isRecord(v['room']) &&
        Array.isArray(v['actions']) &&
        isRecord(v['snapshot'])
      );
    case 'state':
      return (
        typeof v['roomId'] === 'string' &&
        Array.isArray(v['actions']) &&
        isRecord(v['snapshot'])
      );
    case 'rejected':
      return typeof v['seq'] === 'number' && typeof v['reason'] === 'string' && isRecord(v['snapshot']);
    case 'error':
      return typeof v['message'] === 'string';
    case 'opponent':
      return typeof v['playerId'] === 'string' && typeof v['online'] === 'boolean';
    case 'spectators':
      return typeof v['roomId'] === 'string' && Array.isArray(v['spectators']);
    case 'seats':
      return (
        typeof v['roomId'] === 'string' &&
        Array.isArray(v['spectators']) &&
        (v['seat1'] === null || typeof v['seat1'] === 'string') &&
        (v['seat2'] === null || typeof v['seat2'] === 'string')
      );
    default:
      return false;
  }
}

/* ------------------------------------------------------------------ *
 * 客户端复算
 * ------------------------------------------------------------------ */

import { applyAction, createInitialState } from '@jiugong/rules-core';

/** 复算结果 */
export interface ReplayResult {
  readonly state: GameState;
  /** 与服务器快照是否一致 */
  readonly matches: boolean;
  /** 第一个不一致的动作序号（-1 表示动作本身就没问题，是快照不符） */
  readonly divergedAt: number;
}

/**
 * 客户端复算：把动作流从头跑一遍，与服务器快照比对。
 *
 * 这是**防作弊与防 bug 的核心**：
 *   - 服务器说状态是 X，客户端自己算出来也必须是 X
 *   - 不一致 → 说明客户端与服务器的实现有分歧，或有人伪造了消息
 */
export function replayAndVerify(
  actions: readonly RecordedAction[],
  serverSnapshot: GameState,
): ReplayResult {
  let state = createInitialState();

  for (const rec of actions) {
    try {
      state = applyAction(state, rec.action).state;
    } catch {
      // 动作非法 —— 停在这里，与快照必然不符
      return { state, matches: false, divergedAt: rec.seq };
    }
  }

  const matches = statesEqual(state, serverSnapshot);
  return { state, matches, divergedAt: matches ? -1 : actions.length };
}

/** 比较两个状态是否等价（只看影响对局结果的字段） */
export function statesEqual(a: GameState, b: GameState): boolean {
  if (a.cells.length !== b.cells.length) return false;
  for (let i = 0; i < a.cells.length; i++) {
    if (a.cells[i] !== b.cells[i]) return false;
  }
  if (a.owners.length !== b.owners.length) return false;
  for (let i = 0; i < a.owners.length; i++) {
    if (a.owners[i] !== b.owners[i]) return false;
  }
  return (
    a.turn === b.turn &&
    a.forced === b.forced &&
    a.chooser === b.chooser &&
    a.status === b.status &&
    a.winner === b.winner &&
    a.moveCount === b.moveCount &&
    a.firstMoveDone === b.firstMoveDone
  );
}
