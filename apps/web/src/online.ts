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
  type ServerMessage,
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
  /** 收到新动作（可用于动画） */
  onAction?: (action: RecordedAction) => void;
  /** 复算与服务器不一致 */
  onDiverged?: (detail: string) => void;
}

/** 联机客户端 */
export class OnlineClient {
  private socket: WebSocket | null = null;
  private readonly actions: RecordedAction[] = [];
  private state: GameState = createInitialState();
  private status: OnlineStatus = 'idle';
  private yourSeat: Player = 1;
  private nextSeq = 0;
  /** socket 未就绪时暂存的动作，连接就绪后补发 */
  private pending: ClientMessage[] = [];

  constructor(
    private readonly url: string,
    private readonly roomId: RoomId,
    private readonly playerId: PlayerId,
    private readonly cb: ClientCallbacks = {},
  ) {}

  /** 当前状态（客户端复算出来的） */
  getState(): GameState {
    return this.state;
  }

  /** 你的座位 */
  getSeat(): Player {
    return this.yourSeat;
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
    this.setStatus('connecting');
    const socket = new WebSocket(this.url);
    this.socket = socket;

    socket.addEventListener('open', () => {
      this.setStatus('connected');
      this.send({
        type: 'join',
        roomId: this.roomId,
        playerId: this.playerId,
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
      this.setStatus('disconnected');
    });

    socket.addEventListener('error', () => {
      this.setStatus('error', '连接出错');
    });
  }

  /** 断开 */
  disconnect(): void {
    this.pending.length = 0;
    if (this.socket) {
      this.send({ type: 'leave', roomId: this.roomId });
      this.socket.close();
      this.socket = null;
    }
    this.setStatus('idle');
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
