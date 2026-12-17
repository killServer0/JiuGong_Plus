/**
 * 九宫 Plus · 房间界面（参考 YGOMobile）
 *
 * ## 这是**独立界面**，不是浮在棋盘上的卡片
 *
 * 参考 YGOMobile：进游戏先看到「加入房间」表单，连上后变成房间内的座位列表，
 * 房主开始、猜拳分出先后手之后才切到棋盘。
 *
 * ```
 *  ┌─ 界面 1：加入房间 ─────────┐
 *  │  九宫 Plus                 │
 *  │  服务器 [ws://...]         │
 *  │  房间号 [1234]             │
 *  │  昵称   [玩家]             │
 *  │  □ 只想观战                │
 *  │  [ 加入房间 ]              │
 *  └────────────────────────────┘
 *              ↓ 连上
 *  ┌─ 界面 2：房间内 ───────────┐
 *  │  房间 1234        [房主]   │
 *  │  座位1 甲    已准备 ✓      │
 *  │  座位2 乙    未准备        │
 *  │  观战  (无)                │
 *  │  [准备]      [开始游戏]    │
 *  └────────────────────────────┘
 *              ↓ 开始 + 猜拳
 *  ┌─ 界面 3：棋盘 ─────────────┐
 *  └────────────────────────────┘
 * ```
 *
 * ## 阶段
 *
 *   （未连接）→ 加入房间表单
 *   waiting   → 座位列表 + 准备按钮
 *   rps       → 猜拳（石头/剪刀/布），赢家选先后手
 *   playing   → 本界面隐藏，主界面显示棋盘
 *
 * ## 设计原则
 *
 * - 所有状态来自服务器的 `stage` 快照，本地不推断
 * - 按钮可用性由「我是谁 + 阶段 + 是否房主」共同决定
 * - 观战者不显示准备按钮（他们不上桌）
 * - **未连接时不显示座位表**：空房间的座位列表没有意义，只会误导
 */

import type { RoomStage, RpsHand } from '@jiugong/protocol';
import { describeRoom, parseRoom } from './roomCode.js';
import type { RoomRole } from '@jiugong/protocol';

/** 大厅需要的全部输入 */
export interface LobbyState {
  readonly stage: RoomStage;
  /** 是否已连上服务器（false = 显示加入房间表单） */
  readonly connected?: boolean;
  /** 是否还有空座（决定「上桌」按钮是否可用） */
  readonly hasFreeSeat?: boolean;
  /**
   * 是否显示身份切换器。
   *
   * 本地双人 / 人机房间座位恒满、也没有观战概念 ——
   * 显示一个点不动的切换器只会让人困惑。省略时按 true 处理（联机）。
   */
  readonly showIdentity?: boolean;
  /**
   * 对手是否由电脑扮演（本地人机局）。
   *
   * 用到的地方：AI 赢了猜拳时**它自己选边**（在 main.ts 的 onRps 里自动完成）。
   * 界面据此不显示「等对方选先后手…」——本地没有「对方」会去点按钮。
   */
  readonly opponentIsAi?: boolean;
  /** 连接状态文案（connecting / connected / error…） */
  readonly connStatus?: string;
  /** 表单初值 */
  readonly serverUrl?: string;
  readonly roomIdInput?: string;
  readonly nameInput?: string;
  readonly spectate?: boolean;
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
  /** 点「加入房间」 */
  onJoin: (opts: { serverUrl: string; roomId: string; name: string; spectate: boolean }) => void;
  /** 点「离开房间」 */
  onLeave: () => void;
  /** 上桌（观战者 → 空座） */
  onSit: () => void;
  /** 从房间界面返回单机模式 */
  onBackToLocal: () => void;
  /** 离桌（座位 → 观战） */
  onStand: () => void;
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

    /*
     * 未连接 → 只显示「加入房间」表单。
     *
     * 不显示座位表：还没进房就摆一个空座位列表出来，
     * 玩家会以为自己已经坐下了。
     */
    if (s.connected === false) {
      this.root.dataset['view'] = 'join';
      this.root.replaceChildren(this.buildJoinForm(s));
      return;
    }

    this.root.dataset['view'] = 'room';
    this.root.replaceChildren(
      this.buildHeader(s, isHost),
      this.buildSeats(s, mySeat),
      ...(stage.phase === 'waiting' ? [this.buildWaitingActions(s, isHost, isPlayer)] : []),
      ...(stage.phase === 'rps' ? [this.buildRps(s, isPlayer, mySeat)] : []),
    );
  }

  /* ---------------- 加入房间表单 ---------------- */

  /**
   * 加入房间表单（YGOMobile 式的入口页）。
   *
   * 表单控件自己持有 DOM，值从 state 里初始化 ——
   * 不依赖外部把顶部工具栏的输入框搬进来。
   */
  private buildJoinForm(s: LobbyState): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'jg-join';

    const title = document.createElement('h2');
    title.className = 'jg-join-title';
    title.textContent = '加入房间';
    wrap.append(title);

    const hint = document.createElement('p');
    hint.className = 'jg-join-hint';
    hint.textContent = '填好服务器与房间号就能进房。房间号要和对手约定一致。';
    wrap.append(hint);

    /** 造一行「标签 + 输入框」 */
    const field = (
      labelText: string,
      testId: string,
      value: string,
      placeholder: string,
    ): HTMLInputElement => {
      const row = document.createElement('label');
      row.className = 'jg-join-row';

      const span = document.createElement('span');
      span.className = 'jg-join-label';
      span.textContent = labelText;

      const input = document.createElement('input');
      input.className = 'jg-join-input';
      input.type = 'text';
      input.value = value;
      input.placeholder = placeholder;
      input.setAttribute('data-testid', testId);

      row.append(span, input);
      wrap.append(row);
      return input;
    };

    const server = field('服务器', 'join-server', s.serverUrl ?? 'ws://127.0.0.1:5181', 'ws://…');
    const room = field('房间号', 'join-room', s.roomIdInput ?? '', 'BD / AI / AI#2 / 任意房间名');

    /*
     * 房间类型实时提示。
     *
     * 房间号决定模式（BD=本地双人、AI#N=人机、其他=联机），
     * 这个约定必须让用户看得见 —— 否则填了 BD 却以为在等对手。
     */
    const roomHint = document.createElement('p');
    roomHint.className = 'jg-join-roomhint';
    roomHint.setAttribute('data-testid', 'join-room-hint');

    const refreshHint = (): void => {
      const info = parseRoom(room.value);
      roomHint.textContent = describeRoom(info);
      roomHint.dataset['mode'] = info.error ? 'error' : info.mode;
    };
    room.addEventListener('input', refreshHint);
    refreshHint();
    wrap.append(roomHint);

    const name = field('昵称', 'join-name', s.nameInput ?? '', '你的名字');

    // 观战勾选
    const specRow = document.createElement('label');
    specRow.className = 'jg-join-check';
    const spec = document.createElement('input');
    spec.type = 'checkbox';
    spec.checked = s.spectate === true;
    spec.setAttribute('data-testid', 'join-spectate');
    const specText = document.createElement('span');
    specText.textContent = '只想观战（仅联机房间有效）';
    specRow.append(spec, specText);
    wrap.append(specRow);

    // 提交
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'jg-join-submit';
    submit.setAttribute('data-testid', 'join-submit');
    submit.textContent = '加入房间';

    const doJoin = (): void => {
      this.cb.onJoin({
        serverUrl: server.value.trim(),
        roomId: room.value.trim(),
        name: name.value.trim(),
        spectate: spec.checked,
      });
    };

    submit.addEventListener('click', doJoin);
    // 回车也能提交（在输入框里按 Enter 是很自然的动作）
    for (const input of [server, room, name]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doJoin();
      });
    }
    wrap.append(submit);

    /*
     * 返回单机模式。
     *
     * 房间界面是独立页面，顶部那个「对局模式」下拉在游戏界面里 ——
     * 用户在加入表单停留时没有任何入口切回双人/人机。
     */
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'jg-join-back';
    back.setAttribute('data-testid', 'join-back');
    back.textContent = '返回单机模式';
    back.addEventListener('click', () => this.cb.onBackToLocal());
    wrap.append(back);

    // 连接状态提示
    if (s.connStatus && s.connStatus !== 'idle') {
      const status = document.createElement('p');
      status.className = 'jg-join-status';
      status.setAttribute('data-testid', 'join-status');
      status.textContent =
        s.connStatus === 'connecting'
          ? '正在连接…'
          : s.connStatus === 'connected'
            ? '已连接，正在进房…'
            : `连接失败：${s.connStatus}`;
      wrap.append(status);
    }

    return wrap;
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
      /*
       * ⚠️ 类名必须区别于容器 `.jg-lobby-host`。
       *
       * 曾经两者同名，徽章继承了容器的 `max-width: 720px`，
       * 被拉成一条贯穿整行的黄色长条 —— 看上去像布局炸了。
       */
      badge.className = 'jg-lobby-hostbadge';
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

    // 离开房间 —— 回加入表单，可换房间号再进
    const leave = document.createElement('button');
    leave.type = 'button';
    leave.className = 'jg-lobby-leave';
    leave.setAttribute('data-testid', 'lobby-leave');
    leave.textContent = '离开';
    leave.addEventListener('click', () => this.cb.onLeave());
    h.append(leave);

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

    /*
     * 自己在观战 → 显式标出来。
     *
     * 房间界面里没有棋盘，光看名单分不清「我在里面」还是「我在看别人」。
     * 这个徽章就是回答「我是谁」。
     */
    if (mySeat === 0 && s.role === 'spectator') {
      const me = document.createElement('span');
      me.className = 'jg-lobby-mebadge';
      me.setAttribute('data-testid', 'spectator-badge');
      me.textContent = '你在观战';
      spec.append(me);
    }

    wrap.append(spec);

    return wrap;
  }

  private buildWaitingActions(s: LobbyState, isHost: boolean, isPlayer: boolean): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'jg-lobby-actionarea';

    /*
     * 身份切换器（上桌 ⇄ 观战）。
     *
     * 为什么做成**一个控件**而不是「上桌按钮」+「离桌按钮」：
     * 那两个按钮以前分散在两个 if 分支里，观战者只看到「上桌」、
     * 棋手只看到「离桌」，看不出这是「同一个身份的两个状态」，
     * 也看不出「上桌最多 2 人」这条约束。
     *
     * 现在做成两段式开关：当前身份高亮，另一边可点即切换。
     */
    if (s.showIdentity !== false) {
      wrap.append(this.buildIdentitySwitch(s, isPlayer));
    }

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
      // 观战者：说明为什么不能准备
      const hint = document.createElement('span');
      hint.className = 'jg-lobby-hint';
      hint.setAttribute('data-testid', 'lobby-spectator-hint');
      hint.textContent = s.hasFreeSeat
        ? '你在观战 · 上桌后才能准备'
        : '你在观战 · 座位已满（最多 2 人上桌）';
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

    wrap.append(row);
    return wrap;
  }

  /**
   * 身份切换器：上桌 ⇄ 观战。
   *
   * 两种身份互斥，随时可切：
   *   - 上桌：占一个座位（**最多 2 人**），能准备、能开局
   *   - 观战：不占座位，能看完整对局
   *
   * 满座时「上桌」不可点，并在提示里说明原因 ——
   * 不能让人反复点一个没反应的按钮。
   */
  private buildIdentitySwitch(s: LobbyState, isPlayer: boolean): HTMLElement {
    /*
     * 猜拳 / 对局中途**锁定身份**。
     *
     * 服务器也会拒绝这类请求（room.ts 的 sitDown/standUp），
     * 这里禁用按钮是为了「不让用户点了才知道不行」——
     * 界面先表达约束，服务器再兜底，两边一致。
     */
    const locked = s.stage.phase !== 'waiting';

    const box = document.createElement('div');
    box.className = 'jg-idswitch';
    box.setAttribute('data-testid', 'identity-switch');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', '身份');
    if (locked) box.dataset['locked'] = 'true';

    const label = document.createElement('span');
    label.className = 'jg-idswitch-label';
    label.textContent = '我的身份';
    box.append(label);

    const seg = document.createElement('div');
    seg.className = 'jg-idswitch-seg';

    // ---- 上桌 ----
    const sit = document.createElement('button');
    sit.type = 'button';
    sit.className = 'jg-idswitch-btn';
    sit.setAttribute('data-testid', 'identity-sit');
    sit.textContent = '上桌';
    sit.setAttribute('aria-pressed', isPlayer ? 'true' : 'false');
    if (isPlayer) sit.classList.add('is-on');

    /*
     * 可点条件：**自己是观战者 且 有空位**。
     * 已经是棋手时不用点（当前状态），满座时也不能点。
     */
    const canSit = !isPlayer && s.hasFreeSeat === true && !locked;
    sit.disabled = !canSit;
    if (locked) {
      sit.title = '对局已开始，结束后才能换身份';
    } else if (isPlayer) {
      sit.title = '你已在座位上';
    } else if (!s.hasFreeSeat) {
      sit.title = '座位已满（最多 2 人上桌）';
    }
    sit.addEventListener('click', () => {
      if (!sit.disabled) this.cb.onSit();
    });
    seg.append(sit);

    // ---- 观战 ----
    const spec = document.createElement('button');
    spec.type = 'button';
    spec.className = 'jg-idswitch-btn';
    spec.setAttribute('data-testid', 'identity-spectate');
    spec.textContent = '观战';
    spec.setAttribute('aria-pressed', isPlayer ? 'false' : 'true');
    if (!isPlayer) spec.classList.add('is-on');
    spec.disabled = !isPlayer || locked; // 已在观战 / 已锁定 时不可点
    if (locked) spec.title = '对局已开始，结束后才能换身份';
    else if (!isPlayer) spec.title = '你已在观战';
    spec.addEventListener('click', () => {
      if (!spec.disabled) this.cb.onStand();
    });
    seg.append(spec);

    box.append(seg);

    /*
     * 锁定提示。
     *
     * 优先说明「为什么不能换身份」—— 这比「座位已满」更贴近用户当下的疑问：
     * 对局都开始了，还谈什么座位满不满。
     */
    const noteText = locked
      ? '对局进行中 · 身份已锁定'
      : !isPlayer && s.hasFreeSeat !== true
        ? '两位棋手都已上桌'
        : null;

    if (noteText) {
      const note = document.createElement('span');
      note.className = 'jg-idswitch-note';
      note.setAttribute('data-testid', 'identity-note');
      note.textContent = noteText;
      box.append(note);
    }

    return box;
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
      } else if (s.opponentIsAi === true) {
        /*
         * AI 赢了 → 它自己选边（main.ts 的 onRps 里已自动完成）。
         *
         * 这里只显示过渡文案。**不能**显示「等对方选先后手…」——
         * 本地人机没有对方会去点按钮，那样会永远卡住。
         */
        const tip = document.createElement('div');
        tip.className = 'jg-rps-tip';
        tip.setAttribute('data-testid', 'rps-ai-choosing');
        tip.textContent = '电脑赢了，它正在选先后手…';
        wrap.append(tip);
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
