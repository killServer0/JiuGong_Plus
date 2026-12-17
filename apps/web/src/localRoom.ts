/**
 * 九宫 Plus · 本地房间会话
 *
 * ## 为什么要这个东西
 *
 * 需求是「所有对战一律要经过房间和开始步骤」。联机有服务器维护房间状态，
 * 但本地双人和人机没有服务器 —— 如果直接进棋盘，就会出现两套流程：
 * 联机要准备/开始，本地不用。那是三个不一致的入口。
 *
 * 这个模块给本地模式提供**与联机同构的房间状态**：
 *
 * ```
 * 联机：服务器 RoomFlow  ──┐
 *                         ├─→ LobbyState → 同一套房间界面
 * 本地：LocalRoom（这里）──┘
 * ```
 *
 * 界面上两者长得一样、操作顺序一样，只有数据来源不同。
 *
 * ## 本地房间的初始状态
 *
 * - **BD（本地双人）**：A、B 两个座位都有人，**都已准备**，A 是房主。
 *   进房就能点「开始游戏」，**不用猜拳**。
 * - **AI#N（人机）**：座位 1 是你（房主），座位 2 是 AI。
 *   AI **已准备**，你也要准备 —— 都准备好房主（你）才能开始。
 *   开始后**要猜拳**（AI 立刻自动出拳）。
 */

import type { DifficultyKey } from './roomCode.js';
import type { RpsHand, RoomStage } from '@jiugong/protocol';
import type { Player } from '@jiugong/rules-core';

/** 本地房间的玩家标识 */
export const LOCAL_PLAYER_ID = 'local-you';
/** 本地双人的第二位玩家 */
export const LOCAL_GUEST_ID = 'local-guest';
/** 人机房间里 AI 的标识 */
export const LOCAL_AI_ID = 'local-ai';

/** 本地房间配置 */
export interface LocalRoomConfig {
  readonly kind: 'local' | 'ai';
  /** 人机难度（kind='ai' 时有效） */
  readonly difficulty: DifficultyKey | null;
  /** AI 是否开局占中心宫的中心格 */
  readonly aiTakesCenter: boolean;
}

/** 本地房间的可变状态 */
interface LocalFlow {
  phase: RoomStage['phase'];
  seat1Ready: boolean;
  seat2Ready: boolean;
  seat1Hand: RpsHand | null;
  seat2Hand: RpsHand | null;
  rpsWinner: Player | null;
  rpsDraw: boolean;
  firstPlayer: Player | null;
}

/**
 * 本地房间会话。
 *
 * 只维护「房间」这一层（阶段 / 准备 / 猜拳），不碰棋局 ——
 * 棋局仍然由 `GameController` + rules-core 管。
 */
export class LocalRoom {
  readonly config: LocalRoomConfig;

  private flow: LocalFlow;

  constructor(config: LocalRoomConfig) {
    this.config = config;

    /*
     * 初始准备状态按模式分开：
     *
     *   本地双人：两人都已准备 —— 同一台机器，不存在「人还没到」
     *   人机：    只有 AI 已准备 —— 你得自己点一下，确认「我要开始了」
     */
    const local = config.kind === 'local';
    this.flow = {
      phase: 'waiting',
      seat1Ready: local,
      seat2Ready: true,
      seat1Hand: null,
      seat2Hand: null,
      rpsWinner: null,
      rpsDraw: false,
      firstPlayer: null,
    };
  }

  /** 房主恒为座位 1（你） */
  get hostId(): string {
    return LOCAL_PLAYER_ID;
  }

  /** 是否本地双人 */
  get isLocal(): boolean {
    return this.config.kind === 'local';
  }

  /** 是否需要猜拳（本地双人不需要） */
  get needsRps(): boolean {
    return this.config.kind === 'ai';
  }

  /** 当前阶段 */
  get phase(): RoomStage['phase'] {
    return this.flow.phase;
  }

  /** 座位 1 显示名 */
  get seat1Name(): string {
    return this.isLocal ? '玩家 A' : '你';
  }

  /** 座位 2 显示名 */
  get seat2Name(): string {
    if (this.isLocal) return '玩家 B';
    const d = this.config.difficulty ?? 'normal';
    const n = this.config.aiTakesCenter ? '（占中心）' : '';
    return `电脑 · ${AI_LABEL[d]}${n}`;
  }

  /** 导出成与服务器一致的 stage 快照 */
  toStage(): RoomStage {
    return {
      phase: this.flow.phase,
      hostId: this.hostId,
      seat1Ready: this.flow.seat1Ready,
      seat2Ready: this.flow.seat2Ready,
      rps: {
        seat1: this.flow.seat1Hand,
        seat2: this.flow.seat2Hand,
        winner: this.flow.rpsWinner,
        draw: this.flow.rpsDraw,
      },
      firstPlayer: this.flow.firstPlayer,
    };
  }

  /* ---------------- 操作 ---------------- */

  /** 准备 / 取消准备（只有座位 1 能改，座位 2 是 AI 或另一位玩家） */
  setReady(seat: Player, ready: boolean): { ok: true } | { ok: false; reason: string } {
    if (this.flow.phase !== 'waiting') {
      return { ok: false, reason: '对局已开始，不能再改准备状态' };
    }
    if (seat === 1) this.flow.seat1Ready = ready;
    else this.flow.seat2Ready = ready;
    return { ok: true };
  }

  /**
   * 开始游戏。
   *
   * 前置：两人都准备（本地双人一开始就满足；人机要你先点准备）。
   *
   * 开始之后：
   *   - 本地双人 → **直接 playing**（不猜拳）
   *   - 人机     → 进 rps（和电脑打也要猜拳）
   */
  start(): { ok: true; phase: RoomStage['phase'] } | { ok: false; reason: string } {
    if (this.flow.phase !== 'waiting') {
      return { ok: false, reason: '对局已开始' };
    }
    if (!this.flow.seat1Ready || !this.flow.seat2Ready) {
      return { ok: false, reason: '还有棋手没准备' };
    }

    if (this.needsRps) {
      this.flow.phase = 'rps';
      return { ok: true, phase: 'rps' };
    }

    /*
     * 本地双人：不用猜拳，直接开始。
     *
     * 先后手默认 A（座位 1）先 —— 同一台机器上两人轮流按，
     * 谁先手不影响公平性（不像联机涉及网络延迟差异）。
     */
    this.flow.phase = 'playing';
    this.flow.firstPlayer = 1;
    return { ok: true, phase: 'playing' };
  }

  /** 出拳（人机时 AI 侧由调用方自动出） */
  submitHand(seat: Player, hand: RpsHand): { ok: true } | { ok: false; reason: string } {
    if (this.flow.phase !== 'rps') {
      return { ok: false, reason: '现在不是猜拳阶段' };
    }

    if (seat === 1) this.flow.seat1Hand = hand;
    else this.flow.seat2Hand = hand;

    if (this.flow.rpsWinner !== null) return { ok: true };

    if (this.flow.seat1Hand !== null && this.flow.seat2Hand !== null) {
      if (this.flow.seat1Hand === this.flow.seat2Hand) {
        this.flow.rpsDraw = true;
        this.flow.seat1Hand = null;
        this.flow.seat2Hand = null;
      } else {
        this.flow.rpsDraw = false;
        this.flow.rpsWinner = beats(this.flow.seat1Hand, this.flow.seat2Hand) ? 1 : 2;
      }
    }
    return { ok: true };
  }

  /** 猜拳赢家选先后手（选完进 playing） */
  chooseSide(
    seat: Player,
    side: 'first' | 'second',
  ): { ok: true } | { ok: false; reason: string } {
    if (this.flow.phase !== 'rps') {
      return { ok: false, reason: '现在不是选先后手阶段' };
    }
    if (this.flow.rpsWinner === null) {
      return { ok: false, reason: '猜拳还没分出胜负' };
    }
    if (this.flow.rpsWinner !== seat) {
      return { ok: false, reason: '只有猜拳赢家能选先后手' };
    }

    this.flow.firstPlayer = side === 'first' ? seat : seat === 1 ? 2 : 1;
    this.flow.phase = 'playing';
    return { ok: true };
  }

  /** 重开一局（回到 waiting，准备状态复位） */
  reset(): void {
    const local = this.isLocal;
    this.flow = {
      phase: 'waiting',
      seat1Ready: local,
      seat2Ready: true,
      seat1Hand: null,
      seat2Hand: null,
      rpsWinner: null,
      rpsDraw: false,
      firstPlayer: null,
    };
  }
}

/** 石头剪刀布判定 */
function beats(a: RpsHand, b: RpsHand): boolean {
  return (
    (a === 'rock' && b === 'scissors') ||
    (a === 'scissors' && b === 'paper') ||
    (a === 'paper' && b === 'rock')
  );
}

/** AI 难度显示名 */
const AI_LABEL: Record<DifficultyKey, string> = {
  easy: '简单',
  normal: '普通',
  hard: '困难',
  expert: '专家',
};
