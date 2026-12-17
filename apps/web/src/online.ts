/**
 * 九宫 Plus · 联机客户端
 *
 * 核心职责：
 *   1. 收发消息
 *   2. **用同一份 rules-core 复算服务器的动作流**，与服务器快照比对
 *      —— 不一致就说明有 bug 或被篡改（见 @jiugong/protocol 的 replayAndVerify）
 *
 * 客户端**不信任**服务器给的状态，只信任自己复算出来的；
 * 服务器的快照只用来「对答案」。
 */

import {
  decodeServer,
  encode,
  replayAndVerify,
  type ClientMessage,
  type PlayerId,
  type RecordedAction,
  type RoomId,
  type RoomRole,
  type ServerMessage,
  type RoomStage,
} from '@jiugong/protocol';
import { createInitialState } from '@jiugong/rules-core';
import type { Action, GameState, Player } from '@jiugong/rules-core';

/** 客户端状态 */
export type OnlineStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error'
  /** 复算与服务器快照不一致 —— 严重问题 */
  | 'diverged';

/** 客户端事件回调 */
export interface ClientCallbacks {
  /** 状态更新（客户端自己复算出来的，可信） */
  onState?: (state: GameState) => void;
  /** 连接状态变化 */
  onStatus?: (status: OnlineStatus, detail?: string) => void;
  /** 服务器拒绝了动作 */
  onRejected?: (reason: string) => void;
  /** 对手在线状态变化 */
  onOpponent?: (online: boolean) => void;
  /** 观战者名册变化（含显示名，与 id 同序） */
  onSpectators?: (spectators: readonly PlayerId[], names: readonly string[]) => void;
  /** 座位名册变化 */
  onSeats?: (
    seat1: PlayerId | null,
    seat2: PlayerId | null,
    seat1Name: string | null,
    seat2Name: string | null,
  ) => void;
  /** 自己的角色变化（第二个参数为 true 表示满座被降级） */
  onRole?: (role: RoomRole, downgraded: boolean) => void;
  /** 收到新动作（可用于动画） */
  onAction?: (action: RecordedAction) => void;
  /** 复算与服务器不一致 */
  onDiverged?: (detail: string) => void;
  /**
   * 房间流程变化（阶段 / 房主 / 准备 / 猜拳）。
   *
   * 与 `onState` 分开：`onState` 只管棋局，这个是「房间本身」的状态。
   * 棋局没开始时 onState 不会触发，但房间流程一直在变。
   */
  onStage?: (stage: RoomStage) => void;
}

/** 联机客户端 */
export class OnlineClient {
  private socket: WebSocket | null = null;
  private readonly actions: RecordedAction[] = [];
  private state: GameState = createInitialState();
  private status: OnlineStatus = 'idle';
  /**
   * 自己的座位。
   *
   * 观战者为 0 —— 调用方必须先判断 `!== 0` 才能当 Player 用。
   */
  private yourSeat: Player | 0 = 1;
  private nextSeq = 0;
  /** socket 未就绪时暂存的动作，连接就绪后补发 */
  private pending: ClientMessage[] = [];

  /* ---------------- 自动重连 ---------------- */

  /** 重连定时器 */
  private reconnectTimer: number | null = null;
  /** 已连续重试次数（成功后归零） */
  private retryCount = 0;
  /** 是否被主动断开（主动断开不重连） */
  private closedByUser = false;
  /** 是否以观战者身份加入 */
  private readonly spectator: boolean;
  /** 当前观战者名册（来自服务器广播） */
  private spectators: readonly PlayerId[] = [];
  /** 自己的实际角色（服务器分配，可能与意图不同） */
  private myRole: RoomRole = 'spectator';
  /** 是否因满座被降级（客户端据此提示） */
  private downgraded = false;
  /** 座位名册（来自 seats 广播） */
  private seat1: PlayerId | null = null;
  private seat2: PlayerId | null = null;
  /** 观战者显示名（与 critics 同序） */
  private spectatorNames: readonly string[] = [];

  /** 房间流程快照（服务器下发） */
  private stage: RoomStage | null = null;

  /** 重连退避上限（毫秒） */
  private static readonly MAX_BACKOFF = 15_000;
  /** 初始退避（毫秒） */
  private static readonly BASE_BACKOFF = 600;

  constructor(
    private readonly url: string,
    private readonly roomId: RoomId,
    private readonly playerId: PlayerId,
    private readonly cb: ClientCallbacks = {},
    spectator = false,
  ) {
    this.spectator = spectator;
  }

  /** 当前状态（客户端复算出来的） */
  getState(): GameState {
    return this.state;
  }

  /** 你的座位 */
  getSeat(): Player | 0 {
    return this.yourSeat;
  }

  /** 是否为观战者 */
  isSpectator(): boolean {
    return this.spectator;
  }

  /** 当前观战者名册 */
  getSpectators(): readonly PlayerId[] {
    return this.spectators;
  }

  /** 当前观战者显示名 */
  getSpectatorNames(): readonly string[] {
    return this.spectatorNames;
  }

  /** 当前连接状态 */
  getStatus(): OnlineStatus {
    return this.status;
  }

  /** 已收到的动作数 */
  getActionCount(): number {
    return this.actions.length;
  }

  /**
   * 服务端的完整动作流（副本）。
   *
   * 联机模式下客户端**本地不预演**，所以动作历史不能像单机那样在 apply() 里记录。
   * 真正的历史在这里 —— 由服务器广播的 `RecordedAction` 累积而来，
   * 与服务器复算校验用的是同一份数据。
   *
   * 导出存档 / 回放都用它，而不是 controller 的 actionHistory。
   */
  getActions(): Action[] {
    return this.actions.map((r) => r.action);
  }

  /** 连接并加入房间 */
  connect(): void {
    // 手动 connect 视为「用户希望连接」
    this.closedByUser = false;
    this.clearReconnect();

    this.setStatus('connecting');
    const socket = new WebSocket(this.url);
    this.socket = socket;

    socket.addEventListener('open', () => {
      this.setStatus('connected');
      this.retryCount = 0;

      this.send({
        type: 'join',
        roomId: this.roomId,
        playerId: this.playerId,
        // 用 role 表达意图：'play' 会尝试上桌，满员时服务器自动降级为观战
        role: this.spectator ? 'spectate' : 'play',
      });
      // 补发连接期间积压的动作
      const queued = this.pending.splice(0);
      for (const m of queued) this.send(m);
    });

    socket.addEventListener('message', (ev: MessageEvent) => {
      let msg: ServerMessage;
      try {
        msg = decodeServer(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        this.setStatus('error', '收到非法消息');
        return;
      }
      this.handle(msg);
    });

    socket.addEventListener('close', () => {
      this.socket = null;

      // 主动断开（disconnect）不重连
      if (this.closedByUser) {
        this.setStatus('idle');
        return;
      }

      this.setStatus('disconnected');
      this.scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      this.setStatus('error', '连接出错');
    });
  }

  /** 断开 */
  disconnect(): void {
    // 标记为「主动断开」—— close 事件里据此决定不重连
    this.closedByUser = true;
    this.clearReconnect();

    this.pending.length = 0;
    if (this.socket) {
      this.send({ type: 'leave', roomId: this.roomId });
      this.socket.close();
      this.socket = null;
    }
    this.setStatus('idle');
  }

  /** 是否正在等待重连（测试与 UI 可读） */
  isReconnecting(): boolean {
    return this.reconnectTimer !== null;
  }

  /** 已重试次数 */
  getRetryCount(): number {
    return this.retryCount;
  }

  /** 清掉重连定时器 */
  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /**
   * 安排一次重连（指数退避）。
   *
   * 退避序列：600ms → 1.2s → 2.4s → 4.8s → 9.6s → 15s（封顶）。
   * 连接成功后 retryCount 归零，下次断线又从 600ms 开始。
   *
   * 为什么不固定间隔：服务端宕机时固定间隔会变成「每 N 秒打一次」的拒绝服务，
   * 退避能把重试压力随时间摊薄。
   */
  private scheduleReconnect(): void {
    this.clearReconnect();

    const exp = Math.min(OnlineClient.MAX_BACKOFF, OnlineClient.BASE_BACKOFF * 2 ** this.retryCount);
    this.retryCount++;

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closedByUser) return;
      this.connect();
    }, exp);
  }

  /** 上桌：从观战切到空座 */
  sit(): void {
    this.send({ type: 'sit', roomId: this.roomId, playerId: this.playerId });
  }

  /** 离桌：从座位转回观战 */
  stand(): void {
    this.send({ type: 'stand', roomId: this.roomId, playerId: this.playerId });
  }

  /** 自己的当前角色 */
  getRole(): RoomRole {
    return this.myRole;
  }

  /** 是否有空座（观战者据此决定「上桌」按钮是否可用） */
  hasFreeSeat(): boolean {
    return this.seat1 === null || this.seat2 === null;
  }

  /** 断线重连：请求补发漏掉的动作 */
  resync(): void {
    this.send({ type: 'resync', roomId: this.roomId, sinceSeq: this.nextSeq });
  }

  /**
   * 提交一个动作。
   *
   * ⚠️ socket 可能还在 CONNECTING（刚重连就点）—— 此时直接 send 会丢消息。
   * 所以：**未 OPEN 时先入队，连接就绪后补发**。
   */
  /** 当前房间流程（未收到过则为 null） */
  getStage(): RoomStage | null {
    return this.stage;
  }

  /** 准备 / 取消准备 */
  setReady(ready: boolean): void {
    this.send({
      type: 'ready',
      roomId: this.roomId,
      playerId: this.playerId,
      ready,
    });
  }

  /** 房主开始游戏 */
  startGame(): void {
    this.send({
      type: 'start-game',
      roomId: this.roomId,
      playerId: this.playerId,
    });
  }

  /** 猜拳出拳 */
  sendRps(hand: 'rock' | 'scissors' | 'paper'): void {
    this.send({
      type: 'rps',
      roomId: this.roomId,
      playerId: this.playerId,
      hand,
    });
  }

  /** 猜拳赢家选先后手 */
  chooseSide(side: 'first' | 'second'): void {
    this.send({
      type: 'choose-side',
      roomId: this.roomId,
      playerId: this.playerId,
      side,
    });
  }

  /**
   * 对局结束后回到房间（结算界面点「退出」时用）。
   *
   * 与 `disconnect()` 的区别：连接**不断开**，房间和座位都保留，
   * 只是把阶段退回 waiting，双方可以直接再来一局。
   */
  backToRoom(): void {
    this.send({
      type: 'back-to-room',
      roomId: this.roomId,
      playerId: this.playerId,
    });
  }

  submit(action: Action): void {
    const seq = this.nextSeq;
    this.nextSeq++;
    const msg: ClientMessage = { type: 'action', roomId: this.roomId, seq, action };
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.pending.push(msg);
      return;
    }
    this.send(msg);
  }


  private send(msg: ClientMessage): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(encode(msg));
    }
  }

  private setStatus(status: OnlineStatus, detail?: string): void {
    this.status = status;
    this.cb.onStatus?.(status, detail);
  }

  private handle(msg: ServerMessage): void {
    switch (msg.type) {
      case 'welcome': {
        this.yourSeat = msg.room.yourSeat;
        this.spectators = msg.room.spectators;
        this.spectatorNames = msg.room.spectatorNames ?? [];
        this.seat1 = msg.room.seat1;
        this.seat2 = msg.room.seat2;
        if (msg.room.yourRole) {
          /*
           * 降级**直接采用服务器的判定**（`room.downgraded`）。
           *
           * 曾经试过客户端自己推断（「意图是 play 但拿到 spectator」），
           * 在重连、重复 join 等情况下会误判 —— 服务器最清楚当时有没有空位。
           */
          this.downgraded = msg.room.downgraded === true;
          this.myRole = msg.room.yourRole;
        }
        this.cb.onSpectators?.(this.spectators, this.spectatorNames);
        this.cb.onSeats?.(msg.room.seat1, msg.room.seat2, msg.room.seat1Name ?? null, msg.room.seat2Name ?? null);
        this.cb.onRole?.(msg.room.yourRole ?? 'spectator', this.downgraded);
        this.actions.length = 0;
        this.actions.push(...msg.actions);
        this.nextSeq = msg.actions.length;
        this.verify(msg.snapshot);
        break;
      }

      case 'state': {
        for (const rec of msg.actions) {
          this.actions.push(rec);
          this.cb.onAction?.(rec);
        }
        this.nextSeq = Math.max(this.nextSeq, msg.actions.length);
        this.verify(msg.snapshot);
        break;
      }

      case 'rejected': {
        this.cb.onRejected?.(msg.reason);
        // 服务器拒绝动作后，客户端状态必须回退到服务器的权威状态。
        //
        // ⚠️ 快照**无法反推**出唯一动作流（同一个终局可能有很多条路径），
        // 所以不能「用快照重建动作流」——那会让客户端与服务器的动作流错位，
        // 之后的增量推送全部对不上。
        //
        // 正确做法：清空本地动作流，向服务器请求**全量重放**。
        this.actions.length = 0;
        this.state = msg.snapshot;
        this.nextSeq = 0;
        this.cb.onState?.(this.state);
        this.send({ type: 'resync', roomId: this.roomId, sinceSeq: 0 });
        break;
      }

      case 'opponent': {
        this.cb.onOpponent?.(msg.online);
        break;
      }

      case 'seats': {
        this.seat1 = msg.seat1;
        this.seat2 = msg.seat2;
        this.spectators = msg.spectators;
        this.spectatorNames = msg.spectatorNames ?? msg.spectators;
        this.cb.onSeats?.(msg.seat1, msg.seat2, msg.seat1Name ?? null, msg.seat2Name ?? null);
        this.cb.onSpectators?.(this.spectators, this.spectatorNames);
        if (msg.stage) {
          this.stage = msg.stage;
          this.cb.onStage?.(msg.stage);
        }
        break;
      }

      case 'spectators': {
        this.spectators = msg.spectators;
        // 名字缺失时回退到 id，保证与 id 等长
        this.spectatorNames = msg.names ?? msg.spectators;
        this.cb.onSpectators?.(this.spectators, this.spectatorNames);
        break;
      }

      case 'error': {
        this.setStatus('error', msg.message);
        break;
      }
    }
  }

  /**
   * 复算校验：把动作流跑一遍，与服务器快照比对。
   *
   * - 一致 → 用复算结果更新本地状态（可信）
   * - 不一致 → 标记 diverged，并把本地状态回退到服务器快照
   *   （此时宁可相信服务器也不能继续算错）
   */
  private verify(snapshot: GameState): void {
    const result = replayAndVerify(this.actions, snapshot);

    if (result.matches) {
      this.state = result.state;
      this.cb.onState?.(this.state);
      if (this.status === 'diverged') this.setStatus('connected');
      return;
    }

    // 不一致 —— 这是严重问题
    this.state = snapshot;
    this.cb.onState?.(this.state);
    const detail = `本地复算与服务器状态不一致（首个分歧序号 ${result.divergedAt}）`;
    this.cb.onDiverged?.(detail);
    this.setStatus('diverged', detail);
  }

  /** 供测试用：直接注入一条服务器消息 */
  injectServerMessage(msg: ServerMessage): void {
    this.handle(msg);
  }
}
