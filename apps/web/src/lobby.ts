/**
 * 九宫 Plus · 房间大厅（参考 YGOMobile）
 *
 * ## 界面结构
 *
 * ```
 * ┌──────────────────────────────────────┐
 * │  房间 1234            [房主]          │
 * ├──────────────────────────────────────┤
 * │  座位 1  玩家甲        已准备 ✓       │
 * │  座位 2  玩家乙        准备中…        │
 * │  观战    观众A / 观众B                │
 * ├──────────────────────────────────────┤
 * │  [ 准备 ]        [ 开始游戏 ](房主)   │
 * └──────────────────────────────────────┘
 * ```
 *
 * ## 阶段
 *
 *   waiting → 显示座位 + 准备按钮
 *   rps     → 显示猜拳界面（石头/剪刀/布）
 *   猜拳赢家 → 显示「先手 / 后手」选择
 *   playing → 隐藏大厅，显示棋盘
 *
 * ## 设计原则
 *
 * - 所有状态来自服务器的 `stage` 快照，本地不推断
 * - 按钮可用性由「我是谁 + 阶段 + 是否房主」共同决定
 * - 观战者不显示准备按钮（他们不上桌）
 */

import type { RoomStage, RpsHand } from '@jiugong/protocol';
import type { RoomRole } from '@jiugong/protocol';

/** 大厅需要的全部输入 */
export interface LobbyState {
  readonly stage: RoomStage;
  /** 我的角色 */
  readonly role: RoomRole;
  /** 我的 id */
  readonly myId: string;
  readonly seat1Name: string | null;
  readonly seat2Name: string | null;
  readonly spectatorNames: readonly string[];
  readonly roomId: string;
}

/** 大厅回调 */
export interface LobbyCallbacks {
  onReady: (ready: boolean) => void;
  onStart: () => void;
  onRps: (hand: RpsHand) => void;
  onChooseSide: (side: 'first' | 'second') => void;
}

/** 手势的显示名 */
const HAND_LABEL: Record<RpsHand, string> = {
  rock: '石头',
  scissors: '剪刀',
  paper: '布',
};

const HAND_EMOJI: Record<RpsHand, string> = {
  rock: '✊',
  scissors: '✌️',
  paper: '✋',
};

/**
 * 房间大厅。
 *
 * 自己管理 DOM，`render()` 按状态重画。
 */
export class RoomLobby {
  private readonly root: HTMLElement;
  private readonly cb: LobbyCallbacks;

  /** 我是否已准备（用于按钮文案切换） */
  private myReady = false;

  /** 我出的拳（等待对手时显示） */
  private myHand: RpsHand | null = null;

  constructor(parent: HTMLElement, cb: LobbyCallbacks) {
    this.cb = cb;

    this.root = document.createElement('section');
    this.root.className = 'jg-lobby';
    this.root.setAttribute('data-testid', 'lobby');
    parent.append(this.root);
  }

  /**
   * 显示 / 隐藏。
   *
   * ⚠️ 必须**同时**处理外层 host 与内层 .jg-lobby。
   *
   * 踩过的坑：main.ts 创建 host 时设了 `display: none`，
   * 而这里只切 `this.root.hidden` —— 内层 hidden=false 了，
   * 但父容器还是 display:none，屏幕上依然什么都没有。
   * 而 `element.hidden` 读出来是 false，看起来「已经显示了」，极难发现。
   */
  setVisible(visible: boolean): void {
    const host = this.root.parentElement;
    if (host) host.style.display = visible ? '' : 'none';
    this.root.hidden = !visible;
  }

  /** 当前是否真的可见（父容器也没藏） */
  isVisible(): boolean {
    if (this.root.hidden) return false;
    const host = this.root.parentElement;
    if (!host) return true;
    return host.style.display !== 'none';
  }

  /** 重画 */
  render(s: LobbyState): void {
    const { stage } = s;
    const isHost = stage.hostId === s.myId;
    const isPlayer = s.role === 'seat1' || s.role === 'seat2';
    const mySeat = s.role === 'seat1' ? 1 : s.role === 'seat2' ? 2 : 0;

    // 我的准备状态从快照同步（服务器权威）
    if (mySeat === 1) this.myReady = stage.seat1Ready;
    if (mySeat === 2) this.myReady = stage.seat2Ready;

    // 猜拳结束、进入选边阶段时清掉自己的手势
    if (stage.rps.winner !== null) this.myHand = null;

    this.root.replaceChildren(
      this.buildHeader(s, isHost),
      this.buildSeats(s, mySeat),
      ...(stage.phase === 'waiting' ? [this.buildWaitingActions(s, isHost, isPlayer)] : []),
      ...(stage.phase === 'rps' ? [this.buildRps(s, isPlayer, mySeat)] : []),
    );
  }

  /* ---------------- 各区块 ---------------- */

  private buildHeader(s: LobbyState, isHost: boolean): HTMLElement {
    const h = document.createElement('div');
    h.className = 'jg-lobby-head';

    const title = document.createElement('div');
    title.className = 'jg-lobby-room';
    title.textContent = `房间 ${s.roomId}`;
    h.append(title);

    if (isHost) {
      const badge = document.createElement('span');
      badge.className = 'jg-lobby-host';
      badge.setAttribute('data-testid', 'lobby-host-badge');
      badge.textContent = '房主';
      h.append(badge);
    }

    const phase = document.createElement('span');
    phase.className = 'jg-lobby-phase';
    phase.setAttribute('data-testid', 'lobby-phase');
    phase.textContent =
      s.stage.phase === 'waiting' ? '等待准备' : s.stage.phase === 'rps' ? '猜拳' : '对局中';
    h.append(phase);

    return h;
  }

  private buildSeats(s: LobbyState, mySeat: number): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'jg-lobby-seats';

    // 两个座位
    for (const n of [1, 2] as const) {
      const name = n === 1 ? s.seat1Name : s.seat2Name;
      const ready = n === 1 ? s.stage.seat1Ready : s.stage.seat2Ready;

      const row = document.createElement('div');
      row.className = 'jg-lobby-seat';
      row.setAttribute('data-testid', `lobby-seat-${n}`);
      if (mySeat === n) row.classList.add('is-me');

      const label = document.createElement('span');
      label.className = 'jg-lobby-seat-label';
      label.textContent = `座位 ${n}`;
      row.append(label);

      const who = document.createElement('span');
      who.className = 'jg-lobby-seat-name';
      who.textContent = name ?? '（空）';
      row.append(who);

      const state = document.createElement('span');
      state.className = 'jg-lobby-seat-state';
      if (name === null) {
        state.textContent = '';
      } else if (ready) {
        state.textContent = '已准备 ✓';
        state.classList.add('is-ready');
      } else {
        state.textContent = '未准备';
      }
      row.append(state);

      wrap.append(row);
    }

    // 观战者
    const spec = document.createElement('div');
    spec.className = 'jg-lobby-spectators';
    spec.setAttribute('data-testid', 'lobby-spectators');
    const label = document.createElement('span');
    label.className = 'jg-lobby-seat-label';
    label.textContent = '观战';
    spec.append(label);
    const list = document.createElement('span');
    list.className = 'jg-lobby-seat-name';
    list.textContent = s.spectatorNames.length > 0 ? s.spectatorNames.join(' / ') : '（无）';
    spec.append(list);
    wrap.append(spec);

    return wrap;
  }

  private buildWaitingActions(s: LobbyState, isHost: boolean, isPlayer: boolean): HTMLElement {
    const row = document.createElement('div');
    row.className = 'jg-lobby-actions';

    // 准备按钮：只有棋手有
    if (isPlayer) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jg-lobby-btn';
      btn.setAttribute('data-testid', 'lobby-ready');
      btn.textContent = this.myReady ? '取消准备' : '准备';
      if (this.myReady) btn.classList.add('is-active');
      btn.addEventListener('click', () => this.cb.onReady(!this.myReady));
      row.append(btn);
    } else {
      const hint = document.createElement('span');
      hint.className = 'jg-lobby-hint';
      hint.setAttribute('data-testid', 'lobby-spectator-hint');
      hint.textContent = '你在观战，上桌后才能准备';
      row.append(hint);
    }

    // 开始按钮：只有房主有
    if (isHost) {
      const start = document.createElement('button');
      start.type = 'button';
      start.className = 'jg-lobby-btn jg-lobby-btn-primary';
      start.setAttribute('data-testid', 'lobby-start');
      start.textContent = '开始游戏';

      // 可用条件：两座位都有人 + 都准备
      const canStart =
        s.seat1Name !== null &&
        s.seat2Name !== null &&
        s.stage.seat1Ready &&
        s.stage.seat2Ready;
      start.disabled = !canStart;
      if (!canStart) {
        start.title = '需要两位棋手都准备';
      }
      start.addEventListener('click', () => {
        if (!start.disabled) this.cb.onStart();
      });
      row.append(start);
    }

    return row;
  }

  private buildRps(s: LobbyState, isPlayer: boolean, mySeat: number): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'jg-lobby-rps';
    wrap.setAttribute('data-testid', 'lobby-rps');

    const { rps } = s.stage;

    // 已分出胜负 → 显示结果 + 选边（仅赢家）
    if (rps.winner !== null) {
      const result = document.createElement('div');
      result.className = 'jg-rps-result';
      result.setAttribute('data-testid', 'rps-result');

      const s1 = rps.seat1 ? HAND_EMOJI[rps.seat1] : '?';
      const s2 = rps.seat2 ? HAND_EMOJI[rps.seat2] : '?';
      result.textContent = `座位1 ${s1}  vs  ${s2} 座位2  →  座位 ${rps.winner} 获胜`;
      wrap.append(result);

      if (mySeat === rps.winner) {
        const tip = document.createElement('div');
        tip.className = 'jg-rps-tip';
        tip.textContent = '你赢了！选择先手或后手：';
        wrap.append(tip);

        const row = document.createElement('div');
        row.className = 'jg-lobby-actions';

        const first = document.createElement('button');
        first.type = 'button';
        first.className = 'jg-lobby-btn jg-lobby-btn-primary';
        first.setAttribute('data-testid', 'rps-first');
        first.textContent = '我先手';
        first.addEventListener('click', () => this.cb.onChooseSide('first'));
        row.append(first);

        const second = document.createElement('button');
        second.type = 'button';
        second.className = 'jg-lobby-btn';
        second.setAttribute('data-testid', 'rps-second');
        second.textContent = '我后手';
        second.addEventListener('click', () => this.cb.onChooseSide('second'));
        row.append(second);

        wrap.append(row);
      } else {
        const wait = document.createElement('div');
        wait.className = 'jg-rps-tip';
        wait.textContent = '等对方选先后手…';
        wrap.append(wait);
      }

      return wrap;
    }

    // 还没分出胜负 → 出拳
    const tip = document.createElement('div');
    tip.className = 'jg-rps-tip';
    tip.setAttribute('data-testid', 'rps-tip');

    if (!isPlayer) {
      tip.textContent = '观战中，看他们猜拳…';
      wrap.append(tip);
      return wrap;
    }

    if (rps.draw) {
      tip.textContent = '平局，再来一次！';
    } else if (this.myHand !== null) {
      tip.textContent = `你出了${HAND_LABEL[this.myHand]}，等对方…`;
    } else {
      tip.textContent = '猜拳决定谁先手 —— 出拳吧！';
    }
    wrap.append(tip);

    const row = document.createElement('div');
    row.className = 'jg-lobby-actions jg-rps-hands';

    for (const h of ['rock', 'scissors', 'paper'] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jg-lobby-btn jg-rps-hand';
      btn.setAttribute('data-testid', `rps-${h}`);
      btn.textContent = `${HAND_EMOJI[h]} ${HAND_LABEL[h]}`;
      btn.disabled = this.myHand !== null;
      btn.addEventListener('click', () => {
        this.myHand = h;
        this.cb.onRps(h);
      });
      row.append(btn);
    }

    wrap.append(row);
    return wrap;
  }

  /** 重置本地临时状态（断开 / 换房间时用） */
  reset(): void {
    this.myReady = false;
    this.myHand = null;
    this.root.replaceChildren();
  }
}
