import type { RoomStage } from '@jiugong/protocol';
/**
 * 九宫 Plus · Web 宿主 —— 视图层
 *
 * 纯 DOM + CSS Grid，不用游戏引擎：
 * 81 个格子用 81 个 button 元素渲染，对浏览器毫无压力。
 *
 * 职责边界（重要）：
 *   - 本文件只负责「把状态画出来」和「把点击变成动作」
 *   - **所有规则判定都在 @jiugong/rules-core 里**，这里一行规则逻辑都没有
 *   - 这样 UI 改动不会影响规则，规则改动不会影响 UI
 */

import { applyAction, awaitingDesignation, createInitialState, exportSave, isOver, parseSave, playableBoards, replay as replayActions, stringifySave, undoActions, centerHandicap } from '@jiugong/rules-core';
import type {
  Action,
  BoardIndex,
  CellIndex,
  GameEvent,
  GameState,
  Player,
} from '@jiugong/rules-core';
import { DIFFICULTIES, chooseAiMove, decider } from '@jiugong/ai';
import { OnlineClient } from './online.js';
import type { Difficulty } from '@jiugong/ai';

/* ------------------------------------------------------------------ *
 * 编号工具（与 R1.3 / R1.4 一致）
 * ------------------------------------------------------------------ */

/** 宫号 1–9 → 大棋盘上的行（0=下）、列（0=左） */
export function boardOrigin(board: BoardIndex): { row: number; col: number } {
  return { row: Math.floor((board - 1) / 3), col: ((board - 1) % 3) };
}

/** 宫内的格 1–9 → 宫内行（0=下）、列（0=左） */
export function cellOrigin(cell: CellIndex): { row: number; col: number } {
  return { row: Math.floor((cell - 1) / 3), col: ((cell - 1) % 3) };
}

/**
 * 大棋盘上的格（0–8，0=下/左）→ 宫号 + 宫内格号
 */
export function gridToBoardCell(row: number, col: number): { board: BoardIndex; cell: CellIndex } {
  return {
    board: (Math.floor(row / 3) * 3 + Math.floor(col / 3) + 1) as BoardIndex,
    cell: ((row % 3) * 3 + (col % 3) + 1) as CellIndex,
  };
}

/**
 * 把「行 0 在下」的逻辑行转成 CSS Grid 的行号（CSS 行 1 在上）。
 *
 * 大棋盘共 9 行：逻辑行 0（下）→ CSS 行 9；逻辑行 8（上）→ CSS 行 1。
 * 宫内共 3 行：逻辑行 0（下）→ CSS 行 3；逻辑行 2（上）→ CSS 行 1。
 */
export function cssRow(logicalRow: number, totalRows: number): number {
  return totalRows - logicalRow;
}

/* ------------------------------------------------------------------ *
 * 渲染
 * ------------------------------------------------------------------ */

const PLAYER_LABEL: Record<Player, string> = { 1: 'A', 2: 'B' } as unknown as Record<Player, string>;

export interface ViewCallbacks {
  /** 用户点击某个格子（可能非法，由调用方决定如何处理） */
  onCellClick: (board: BoardIndex, cell: CellIndex) => void;
  /** 用户点击某个宫（用于死宫指定） */
  onBoardClick: (board: BoardIndex) => void;
}

export class GameView {
  private readonly root: HTMLElement;
  private readonly boardEl: HTMLDivElement;
  private readonly statusEl: HTMLDivElement;
  private readonly logEl: HTMLOListElement;
  private readonly cells = new Map<string, HTMLButtonElement>();
  private readonly boards = new Map<BoardIndex, HTMLDivElement>();
  private state: GameState = createInitialState();
  /** AI 是否正在思考 */
  private aiThinking = false;
  /** 联机状态条 */
  private onlineEl: HTMLDivElement | null = null;
  /** 观战条（数量 / 身份 / 名单） */
  private spectatorEl: HTMLDivElement | null = null;
  /** 自己的显示名（用于在观战名册里区分自己） */
  private selfName = '';
  /** 是否处于观战视角（影响状态条文案） */
  private isSpectatorView = false;
  /** 座位布局条 */
  private seatEl: HTMLDivElement | null = null;
  /** 缓存的观战名册（供身份变化时重绘） */
  private cachedSpectators: readonly string[] = [];

  /** 房间流程快照（null = 非联机或无 stage） */
  private roomStage: RoomStage | null = null;

  /** 当前阶段（供测试与调试读取） */
  getPhase(): RoomStage['phase'] | null {
    return this.roomStage?.phase ?? null;
  }
  /** 棋盘当前是否显示（避免重复设 class） */
  private boardVisible = true;

  constructor(root: HTMLElement, private readonly cb: ViewCallbacks) {
    this.root = root;
    this.root.classList.add('jg-app');
    this.root.innerHTML = '';

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'jg-status';
    this.statusEl.setAttribute('data-testid', 'status');

    this.boardEl = document.createElement('div');
    this.boardEl.className = 'jg-board';
    this.boardEl.setAttribute('data-testid', 'board');
    this.boardEl.setAttribute('role', 'grid');
    this.boardEl.setAttribute('aria-label', '九宫棋盘');

    this.logEl = document.createElement('ol');
    this.logEl.className = 'jg-log';
    this.logEl.setAttribute('data-testid', 'log');

    this.buildBoard();
    this.root.append(this.statusEl, this.boardEl, this.logEl);
    this.render();
  }

  /** 构建 81 个格子 + 9 个宫的容器 */
  private buildBoard(): void {
    /**
     * DOM 顺序决定宫在外层 3×3 网格里的位置（CSS Grid 按源码顺序自动排布）。
     *
     * R1.3 要求（左下为 1，行优先）：
     *
     *       7 8 9      ← 上
     *       4 5 6      ← 中
     *       1 2 3      ← 下
     *
     * CSS Grid 的第一项落在左上角，所以源码顺序必须写成上面这张表的样子：
     * 第 1 个是宫 7，第 9 个是宫 3。**不能简单倒序** —— 倒序会让宫 1 跑到右下角。
     */
    const order: BoardIndex[] = [7, 8, 9, 4, 5, 6, 1, 2, 3];

    for (const board of order) {
      const boardEl = document.createElement('div');
      boardEl.className = 'jg-sub';
      boardEl.dataset['board'] = String(board);
      boardEl.setAttribute('data-testid', `board-${board}`);

      const label = document.createElement('span');
      label.className = 'jg-sub-label';
      label.textContent = String(board);
      label.setAttribute('data-testid', `board-label-${board}`);
      boardEl.append(label);

      /*
       * 占领标识：整个宫被 A 或 B 拿下时，盖一个大 ✕ / ○。
       *
       * 为什么需要：原来只用边框颜色区分（绿= A、红= B），
       * 棋盘缩小或色弱时几乎看不出「这个宫已经被拿走了」。
       * 大字符最直观 —— 一眼就能看到哪些宫已经封死。
       *
       * 用独立覆盖层而不是替换宫内容：宫内的落子痕迹要保留
       * （玩家需要看到「怎么赢的」），标识叠在上面就行。
       */
      const mark = document.createElement('span');
      mark.className = 'jg-sub-owner-mark';
      mark.setAttribute('data-testid', `board-owner-${board}`);
      mark.setAttribute('aria-hidden', 'true');
      boardEl.append(mark);

      for (let c = 1; c <= 9; c++) {
        const cell = c as CellIndex;
        const cellOriginPos = cellOrigin(cell);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'jg-cell';
        btn.dataset['board'] = String(board);
        btn.dataset['cell'] = String(cell);
        btn.setAttribute('data-testid', `cell-${board}-${cell}`);
        btn.setAttribute('role', 'gridcell');
        btn.setAttribute('aria-label', `宫 ${board} 格 ${cell}`);
        // 宫内逻辑行 0 在下 → CSS 行号倒过来（宫内共 3 行）
        btn.style.gridRow = String(cssRow(cellOriginPos.row, 3));
        btn.style.gridColumn = String(cellOriginPos.col + 1);

        const mark = document.createElement('span');
        mark.className = 'jg-mark';
        btn.append(mark);

        btn.addEventListener('click', () => this.cb.onCellClick(board, cell));
        boardEl.append(btn);
        this.cells.set(`${board}-${cell}`, btn);
      }

      boardEl.addEventListener('click', (e) => {
        // 点宫标签或宫内空白处 → 视为选中该宫
        if (e.target === boardEl || e.target === label) this.cb.onBoardClick(board);
      });

      this.boards.set(board, boardEl);
      this.boardEl.append(boardEl);
    }
  }

  /** 更新视图 */
  render(state: GameState = this.state, events: readonly GameEvent[] = []): void {
    this.state = state;

    if (this.aiThinking) {
      // AI 思考中：只更新数据，不覆盖「AI 思考中…」提示
      this.renderBoard(state);
      this.renderLog(events);
      return;
    }

    this.renderStatus(state);
    this.renderBoard(state);
    this.renderLog(events);
  }

  private renderStatus(state: GameState): void {
    const parts: string[] = [];

    if (isOver(state)) {
      if (state.status === 'draw') {
        parts.push('和棋');
      } else {
        parts.push(`${PLAYER_LABEL[state.winner!]} 获胜`);
      }
      const a = state.owners.filter((o) => o === 1).length;
      const b = state.owners.filter((o) => o === 2).length;
      parts.push(`占领 ${a} : ${b}`);
    } else if (awaitingDesignation(state)) {
      const chooser = state.chooser as Player;
      parts.push(`${PLAYER_LABEL[chooser]} 指定落点宫`);
      if (chooser !== state.turn) {
        parts.push(`（由 ${PLAYER_LABEL[state.turn]} 代为落子）`);
      }
    } else {
      parts.push(`${PLAYER_LABEL[state.turn]} 落子`);
      if (state.forced !== 0) {
        parts.push(`必须进入宫 ${state.forced}`);
      }
    }

    // 观战时前置身份标记，避免误以为轮到自己
    if (this.isSpectatorView) {
      parts.unshift('观战');
    }

    this.statusEl.textContent = parts.join(' · ');
    this.statusEl.dataset['turn'] = String(state.turn);
    this.statusEl.dataset['chooser'] = String(state.chooser);
    this.statusEl.dataset['forced'] = String(state.forced);
    this.statusEl.dataset['status'] = state.status;
    this.statusEl.dataset['spectator'] = this.isSpectatorView ? 'true' : 'false';
  }

  private renderBoard(state: GameState): void {
    const choosing = awaitingDesignation(state);

    /**
     * 可高亮的宫：
     *   - 指定态（chooser !== 0）：内核的 legalBoards 返回空数组
     *     （有待指定时不能落子），所以这里改用「所有活宫」——
     *     占领者要能挑一个宫发配对手过去。
     *   - 强制态（forced !== 0）：高亮那个必须进的宫。
     *   - 其余情况（首手或无约束）：**不高亮**。
     *     首手可以落在任意宫，全高亮等于没高亮，反而看不清棋盘。
     */
    const legal = choosing
      ? new Set(playableBoards(state))
      : state.forced !== 0
        ? new Set([state.forced as BoardIndex])
        : new Set<BoardIndex>();

    for (const [key, btn] of this.cells) {
      const [bStr, cStr] = key.split('-');
      const board = Number(bStr) as BoardIndex;
      const cell = Number(cStr) as CellIndex;

      const owner = state.owners[board - 1];
      const value = state.cells[(board - 1) * 9 + (cell - 1)] as 0 | Player;

      btn.classList.toggle('jg-cell--a', value === 1);
      btn.classList.toggle('jg-cell--b', value === 2);
      btn.classList.toggle('jg-cell--taken', value !== 0);
      btn.classList.toggle('jg-cell--forced', !choosing && legal.has(board));
      btn.classList.toggle('jg-cell--selectable', choosing && legal.has(board));

      /*
       * 可点判定。四个条件**缺一不可**：
       *
       *   1. 宫未被占领（已封死的宫不能再进）
       *   2. 该格是空的（不能覆盖已有棋子）
       *   3. 对局进行中（结束后不能继续落）
       *   4. 若处于强制态，只能点 `forced` 那一宫
       *
       * ⚠️ 曾经只判了第 1 条 `btn.disabled = boardDead` ——
       * 结果「必须进宫 1」时其它 8 宫照样能点，已落子的格子也能再点。
       * 玩家点下去被服务器拒，界面还不给任何反馈，表现为「点了没反应」。
       */
      const boardDead = owner !== 0;
      const occupied = value !== 0;
      const over = isOver(state);

      /*
       * 可点判定分两种情况 —— 待指定 vs 正常落子。
       *
       * **待指定（choosing）**：点宫内的格子等于「选这个宫」。
       *   所以只要求该宫还活着、对局没结束。
       *   ⚠️ 不能套用落子那套规则（occupied / wrongBoard）——
       *   否则待指定时会一个格子都点不动，玩家卡死。
       *
       * **正常落子**：四条缺一不可
       *   1. 宫未占领
       *   2. 格是空的
       *   3. 对局进行中
       *   4. 若强制态，只能进 forced 那宫
       */
      let disabled: boolean;
      if (choosing) {
        disabled = boardDead || over;
      } else {
        const wrongBoard = state.forced !== 0 && board !== state.forced;
        disabled = boardDead || occupied || over || wrongBoard;
      }

      btn.disabled = disabled;

      const mark = btn.firstElementChild as HTMLSpanElement;
      mark.textContent = value === 1 ? '✕' : value === 2 ? '○' : '';
    }

    for (const [board, el] of this.boards) {
      const owner = state.owners[board - 1];
      el.classList.toggle('jg-sub--a', owner === 1);
      el.classList.toggle('jg-sub--b', owner === 2);
      el.classList.toggle('jg-sub--draw', owner === 3);
      el.classList.toggle('jg-sub--forced', !choosing && legal.has(board));
      el.classList.toggle('jg-sub--selectable', choosing && legal.has(board));
      el.dataset['owner'] = String(owner);

      /*
       * 大标识：A 用 ✕，B 用 ○，平局宫用「—」。
       *
       * 平局宫也要标 —— 它同样是「已封死、不能再进」，
       * 不给标识的话玩家会反复去点。
       */
      const markEl = el.querySelector<HTMLElement>('.jg-sub-owner-mark');
      if (markEl) {
        markEl.textContent = owner === 1 ? '✕' : owner === 2 ? '○' : owner === 3 ? '—' : '';
      }
    }
  }

  /**
   * 更新观战条。
   *
   * 两种情形显示不同内容：
   *   - **自己是观战者** → 「观战中」徽章 + 其他人名单，同时在棋盘上加只读标记
   *   - **自己是玩家** → 只显示有多少人在看
   *
   * @param names 观战者显示名（与自己在不在里面无关，是完整名册）
   * @param selfIsSpectator 自己是否是观战者
   */
  /**
   * 更新房间流程状态。
   *
   * 只做一件事：**非 playing 阶段把棋盘藏起来**。
   *
   * 为什么藏：waiting / rps 阶段还没开始下棋，露一个空棋盘出来
   * 会让人以为能落子。大厅覆盖在上方，棋局开始才切回棋盘。
   *
   * @param stage 服务器下发的流程快照
   */
  setRoomStage(stage: RoomStage | null): void {
    this.roomStage = stage;

    if (stage === null) {
      // 没收到 stage（单人/人机）→ 棋盘始终可见
      this.setBoardVisible(true);
      return;
    }

    this.setBoardVisible(stage.phase === 'playing');
  }

  /** 棋盘可见性（含棋盘外的日志区，一起藏） */
  private setBoardVisible(visible: boolean): void {
    if (this.boardVisible === visible) return;
    this.boardVisible = visible;
    this.root.dataset['boardVisible'] = visible ? 'true' : 'false';
    this.root.classList.toggle('is-board-hidden', !visible);
  }

  setSpectators(names: readonly string[], selfIsSpectator: boolean): void {
    const count = names.length;

    // 自己不是观战者、也没有别人在看 → 不显示
    if (count === 0 && !selfIsSpectator) {
      this.spectatorEl?.remove();
      this.spectatorEl = null;
      this.clearSpectatorView();
      return;
    }

    if (!this.spectatorEl) {
      this.spectatorEl = document.createElement('div');
      this.spectatorEl.className = 'jg-spectators';
      this.spectatorEl.setAttribute('data-testid', 'spectator-count');
      this.root.insertBefore(this.spectatorEl, this.statusEl);
    }

    // 缓存名册，供 setSelfRole 重绘时复用
    this.cachedSpectators = names;

    this.spectatorEl.replaceChildren();
    this.spectatorEl.dataset['self'] = selfIsSpectator ? 'true' : 'false';

    if (selfIsSpectator) {
      // 自己观战：突出身份，避免误以为轮到自己
      const badge = document.createElement('span');
      badge.className = 'jg-spectators-badge';
      badge.textContent = '观战中 · 只读';
      badge.setAttribute('data-testid', 'spectator-badge');
      this.spectatorEl.append(badge);
    }

    const text = document.createElement('span');
    text.className = 'jg-spectators-text';

    if (count === 0) {
      // 自己刚进来，名册还没广播到
      text.textContent = '暂无其他观战者';
    } else if (selfIsSpectator) {
      // 名单里包含自己，标出来
      const others = names.filter((n) => n !== this.selfName);
      text.textContent =
        others.length > 0
          ? `${count} 人在看：${this.formatNames(names)}`
          : `只有你在看`;
    } else {
      text.textContent = `${count} 人观战`;
    }

    this.spectatorEl.append(text);
    this.spectatorEl.title = names.join('、');

    // 观战时给棋盘加只读视觉标记 + 状态条文案
    this.isSpectatorView = selfIsSpectator;
    this.applySpectatorView(selfIsSpectator);
    this.renderStatus(this.state);
  }

  /** 记录自己的显示名（用于在名册里区分自己） */
  setSelfName(name: string): void {
    this.selfName = name;
  }

  /**
   * 更新自己的角色。
   *
   * ⚠️ 必须同时**重绘观战条**：徽章（「观战中 · 只读」）是在
   * `setSpectators` 里渲染的，只改 isSpectatorView 的话，
   * 从座位离桌变成观战时徽章不会出现 —— 玩家看不出自己已经在观战。
   */
  setSelfRole(role: string): void {
    this.isSpectatorView = role === 'spectator';
    this.applySpectatorView(this.isSpectatorView);
    this.renderStatus(this.state);

    // 用缓存的观战名册重绘（名单可能还没变，但身份变了）
    this.setSpectators(this.cachedSpectators, this.isSpectatorView);
  }

  /**
   * 更新座位布局条。
   *
   * 显示「谁坐在哪个座位」，让所有人（尤其想上桌的观战者）
   * 一眼看出还有没有空位。
   */
  setSeatLayout(
    seat1: string | null,
    seat2: string | null,
    name1: string | null,
    name2: string | null,
  ): void {
    if (!this.seatEl) {
      this.seatEl = document.createElement('div');
      this.seatEl.className = 'jg-seat-bar';
      this.seatEl.setAttribute('data-testid', 'seat-bar');
      this.root.insertBefore(this.seatEl, this.statusEl);
    }

    const fmt = (id: string | null, name: string | null, seat: number): string =>
      id ? `座位${seat} ${name || id}` : `座位${seat} 空`;

    this.seatEl.textContent = `${fmt(seat1, name1, 1)}　·　${fmt(seat2, name2, 2)}`;
    this.seatEl.dataset['full'] = seat1 && seat2 ? 'true' : 'false';
  }

  /** 名字太多时截断，避免撑爆一行 */
  private formatNames(names: readonly string[]): string {
    const MAX = 4;
    if (names.length <= MAX) return names.join('、');
    return `${names.slice(0, MAX).join('、')} 等 ${names.length} 人`;
  }

  /** 给棋盘加/去只读标记 */
  private applySpectatorView(on: boolean): void {
    if (this.boardEl) {
      this.boardEl.dataset['readonly'] = on ? 'true' : 'false';
    }
  }

  private clearSpectatorView(): void {
    this.applySpectatorView(false);
  }

  /** 联机状态提示（显示在状态条上方） */
  setOnlineStatus(status: string, detail?: string): void {
    const text = detail ? status + '：' + detail : status;
    if (!this.onlineEl) {
      this.onlineEl = document.createElement('div');
      this.onlineEl.className = 'jg-online';
      this.onlineEl.setAttribute('data-testid', 'online-status');
      this.root.insertBefore(this.onlineEl, this.statusEl);
    }
    this.onlineEl.textContent = text;
    this.onlineEl.dataset['status'] = status;
  }

  /** 往走子记录里追加一条消息 */
  addLog(kind: 'info' | 'error', text: string): void {
    this.root.querySelector('.jg-log-empty')?.remove();
    const li = document.createElement('li');
    li.className = 'jg-log-item jg-log-item--' + kind;
    li.textContent = text;
    this.logEl.prepend(li);
  }

  /** 切换「AI 思考中」的界面提示 */
  setAiThinking(on: boolean): void {
    this.aiThinking = on;
    this.root.classList.toggle('jg-ai-thinking', on);
    this.statusEl.dataset['aiThinking'] = on ? 'true' : 'false';
    if (on) {
      this.statusEl.dataset['aiPrevious'] = this.statusEl.textContent ?? '';
      this.statusEl.textContent = 'AI 思考中…';
      this.statusEl.classList.add('jg-status--thinking');
    } else {
      this.statusEl.classList.remove('jg-status--thinking');
    }
  }

  /**
   * 用完整事件流**重建**走子记录。
   *
   * 悔棋 / 导入存档后，之前的增量记录已经无效 —— 必须清掉重来，
   * 否则会出现「棋盘空了但记录还在」这类不一致。
   *
   * 事件流由内核重放动作历史得到，与局面严格对应。
   */
  rebuildLog(events: readonly GameEvent[]): void {
    this.logEl.replaceChildren();
    this.renderLog(events);
  }

  private renderLog(events: readonly GameEvent[]): void {
    if (events.length === 0) {
      // 空态：还没有任何记录时显示提示，而不是一个空框。
      // 必须去重 —— render 会被反复调用，否则会追加出多个空态提示。
      // ⚠️ 判断依据是**棋盘上有没有子**，不是 events 是否为空 ——
      //    联机模式下状态由服务器推送，events 可能为空但盘上已有子。
      const hasStones = this.state.cells.some((v) => v !== 0);

      if (hasStones) {
        // 盘上已有子（如导入存档）：**移除**可能残留的空态提示再返回，
        // 否则会出现「明明走了棋，却还显示还没有落子」。
        this.root.querySelector('.jg-log-empty')?.remove();
        return;
      }

      if (!this.root.querySelector('.jg-log-empty')) {
        const empty = document.createElement('div');
        empty.className = 'jg-log-empty';
        empty.setAttribute('data-testid', 'log-empty');
        empty.textContent = '还没有落子 —— A 先手，不能落在中心宫的中心格';
        // 插在走子记录框**之前**，保持视觉顺序（记录区在最后）
        this.root.insertBefore(empty, this.logEl);
      }
      return;
    }

    // 有记录了（或盘上已有子）：移除空态
    this.root.querySelector('.jg-log-empty')?.remove();

    for (const ev of events) {
      const li = document.createElement('li');
      li.className = 'jg-log-item';
      li.dataset['event'] = ev.type;

      switch (ev.type) {
        case 'move':
          li.textContent = `${PLAYER_LABEL[ev.player]} 落子：宫 ${ev.board} · 格 ${ev.cell}`;
          break;
        case 'capture':
          li.textContent = `${PLAYER_LABEL[ev.player]} 占领宫 ${ev.board}`;
          li.classList.add('jg-log-item--capture');
          break;
        case 'board-draw':
          li.textContent = `宫 ${ev.board} 判为平局宫`;
          li.classList.add('jg-log-item--draw');
          break;
        case 'win':
          li.textContent =
            ev.reason === 'board-line'
              ? `${PLAYER_LABEL[ev.player]} 连成三宫，获胜！`
              : `${PLAYER_LABEL[ev.player]} 占领数更多，获胜！`;
          li.classList.add('jg-log-item--win');
          break;
        case 'draw':
          li.textContent = '占领数相同，和棋';
          li.classList.add('jg-log-item--draw');
          break;
        case 'force':
          li.textContent = `下一手必须进入宫 ${ev.board}`;
          break;
        case 'designate-request':
          li.textContent = `${PLAYER_LABEL[ev.chooser]} 获得指定权`;
          li.classList.add('jg-log-item--designate');
          break;
        case 'designated':
          li.textContent = `指定落点：宫 ${ev.board}`;
          li.classList.add('jg-log-item--designate');
          break;
      }
      this.logEl.prepend(li);
    }
  }
}

/* ------------------------------------------------------------------ *
 * 控制器
 * ------------------------------------------------------------------ */

/** 对局模式 */
export type GameMode = 'pvp' | 'pve' | 'online';

export interface GameOptions {
  /** 对局模式：双人对战 / 人机对战 / 联机对战 */
  readonly mode: GameMode;
  /** 人机对战时，AI 执子方 */
  readonly aiPlayer: Player;
  /** 难度 */
  readonly difficulty: Difficulty;
  /** 联机服务器地址（ws://…） */
  readonly serverUrl?: string | undefined;
  /** 联机房间号 */
  readonly roomId?: string | undefined;
  /** 联机玩家标识 */
  readonly playerId?: string | undefined;
  /** 状态变化回调（用于同步外部 UI，如悔棋按钮的可用状态） */
  readonly onStateChange?: (() => void) | undefined;
  /** 角色变化回调（用于同步外部 UI，如上桌按钮） */
  readonly onRoleChange?: ((role: string, downgraded: boolean) => void) | undefined;
  /** 以观战者身份加入联机房间（不占座位、不能落子） */
  readonly spectator?: boolean | undefined;
  /**
   * 房间流程 / 座位 / 观战名册变化时通知外部。
   *
   * 大厅（lobby.ts）靠它重画 —— 准备状态、猜拳结果、房主身份
   * 都从这条通路取，而不是各改各的 DOM。
   */
  readonly onLobbyChange?: (() => void) | undefined;
}

export class GameController {
  private state: GameState = createInitialState();
  /** AI 是否正在思考 */
  private aiThinking = false;
  private readonly view: GameView;
  private options: GameOptions;
  private aiTimer: number | null = null;
  /** 联机客户端 */
  private online: OnlineClient | null = null;
  /** 联机状态提示 */
  private onlineStatus = '';
  /**
   * 本局的动作历史。
   *
   * 只记动作不记状态 —— 状态可由内核确定性复算。
   * 这是导出存档、以及将来做「悔棋」的唯一数据源。
   */
  private actionHistory: Action[] = [];
  /** 对局开始时间（用于存档元信息） */
  private startedAt = new Date().toISOString();

  /* ---------- 房间流程相关（供大厅读取）---------- */

  /** 房间流程快照（服务器下发，null 表示还没收到） */
  private stage: RoomStage | null = null;
  private seat1Name: string | null = null;
  private seat2Name: string | null = null;
  private spectatorNames: readonly string[] = [];

  /**
   * AI 是否开局占中心宫的中心格（AI#4 及以上）。
   *
   * 与 `reset()` 配合：为 true 时初始局面预置那颗子。
   * 预置**不算一步**（moveCount 仍 0），所以不影响先后手。
   */
  private aiTakesCenter = false;

  constructor(root: HTMLElement, options?: Partial<GameOptions>) {
    this.options = {
      mode: options?.mode ?? 'pvp',
      aiPlayer: options?.aiPlayer ?? 2,
      difficulty: options?.difficulty ?? DIFFICULTIES.normal,
      serverUrl: options?.serverUrl,
      roomId: options?.roomId,
      playerId: options?.playerId,
      onStateChange: options?.onStateChange,
      onRoleChange: options?.onRoleChange,
      spectator: options?.spectator,
      /*
       * ⚠️ 新增 GameOptions 字段**必须**在这里补一行。
       *
       * 构造器是显式逐字段复制的，漏写就是「类型检查通过、运行时永远拿不到」。
       * 本项目已经因为漏 onRoleChange 踩过一次，这次 onLobbyChange 又踩了一次。
       */
      onLobbyChange: options?.onLobbyChange,
    };
    this.view = new GameView(root, {
      onCellClick: (board, cell) => this.handleCellClick(board, cell),
      onBoardClick: (board) => this.handleBoardClick(board),
    });
  }

  /** 当前状态（供测试读取） */
  getState(): GameState {
    return this.state;
  }

  /** AI 是否正在思考 */
  isAiThinking(): boolean {
    return this.aiThinking;
  }

  /** 重开一局 */
  /**
   * 重开一局。
   *
   * @param handicapOwner 让子归属方。省略时用 `options.aiPlayer`。
   *
   * 显式传参是为了修一个坑：猜拳选边会改 `options.aiPlayer`，
   * 而让子必须跟着「最终的 AI 方」走，不能跟着「上一次的 AI 方」。
   */
  reset(handicapOwner?: Player): void {
    this.cancelAi();

    /*
     * 初始局面。
     *
     * AI#4 及以上要让 AI 天生占有中心宫的中心格 ——
     * 用 `centerHandicap()` 预置，**不是**「AI 先落一手」：
     * 后者会让 AI 白得一手先手，而需求是照常猜拳定先后。
     */
    const owner = handicapOwner ?? this.options.aiPlayer;
    this.state =
      this.options.mode === 'pve' && this.aiTakesCenter
        ? createInitialState(undefined, centerHandicap(owner))
        : createInitialState();

    this.actionHistory = [];
    this.startedAt = new Date().toISOString();
    this.view.rebuildLog([]);
    this.view.render(this.state, []);
    this.options.onStateChange?.();

    /*
     * 切到非联机模式时**必须断开**联机客户端。
     *
     * 否则房间界面的 stage 还留着，`syncScreen()` 会继续判定
     * 「已连接且未开局」→ 停在房间界面，切回双人模式却进不了棋盘。
     */
    if (this.options.mode !== 'online' && this.online) {
      this.online.disconnect();
      this.online = null;
      this.onlineStatus = 'idle';
      this.stage = null;
      this.seat1Name = null;
      this.seat2Name = null;
      this.spectatorNames = [];
      this.view.setOnlineStatus('idle');
      this.view.setRoomStage(null);
    }

    if (this.options.mode === 'online') {
      /*
       * ⚠️ 联机模式**不自动连接**。
       *
       * 房间界面的流程是：切到联机 → 看到「加入房间」表单 → 填完点提交 → 才连。
       * 若这里直接 connectOnline()，会用顶部控件的默认值（房间 room1）连上去，
       * 用户还没输入房间号就已经在房间里了 —— 表单根本没机会显示。
       */
      this.onlineStatus = 'idle';
      this.view.setOnlineStatus('idle');
      this.options.onLobbyChange?.();
    } else {
      this.maybeTriggerAi();
    }
  }

  /**
   * 用给定参数加入房间（房间界面的「加入房间」按钮走这里）。
   *
   * @returns 参数不全时返回原因
   */
  joinRoom(opts: {
    serverUrl: string;
    roomId: string;
    name: string;
    spectate: boolean;
  }): string | null {
    if (!opts.serverUrl) return '请填写服务器地址';
    if (!opts.roomId) return '请填写房间号';
    if (!opts.name) return '请填写昵称';

    this.options = {
      ...this.options,
      mode: 'online',
      serverUrl: opts.serverUrl,
      roomId: opts.roomId,
      playerId: opts.name,
      spectator: opts.spectate,
    };

    this.connectOnline();
    return null;
  }

  /** 本局已走的动作数（供测试与 UI 读取） */
  getActionCount(): number {
    // 与 getActions() 用同一数据源 —— 联机时历史在 online 里
    return this.getActions().length;
  }

  /**
   * 本局动作历史的**副本**（供导出 / 回放使用）。
   *
   * ⚠️ 联机模式的数据源不同：
   *   - 单机：`actionHistory`（apply() 里累积）
   *   - 联机：`online.getActions()`（服务器广播的动作流）
   *
   * 联机时客户端本地不预演，apply() 直接 return，`actionHistory` 是空的。
   * 若这里只读 `actionHistory`，联机局导出会得到空存档、回放也只能看到空棋盘。
   *
   * 返回副本而不是内部数组：调用方（回放器）不应篡改进行中的对局历史。
   */
  getActions(): Action[] {
    if (this.options.mode === 'online') {
      return this.online?.getActions() ?? [];
    }
    return [...this.actionHistory];
  }

  /**
   * 悔棋：撤销末尾 `steps` 步。
   *
   * 用内核的 `undoActions` 重放剩余动作，而不是缓存历史状态 ——
   * 这样撤销后的局面与「从一开始就少走这几步」完全一致，不会漂移。
   *
   * 联机模式下不允许悔棋（服务器权威，单方面撤销会导致两端不一致）。
   *
   * @returns 实际撤销的步数；不可悔棋时返回 0
   */
  undo(steps = 1): number {
    if (this.options.mode === 'online') return 0;
    if (this.actionHistory.length === 0) return 0;

    this.cancelAi();

    const result = undoActions(this.actionHistory, steps);
    if (result.undone === 0) return 0;

    this.actionHistory = [...result.actions];
    this.state = result.state;
    this.view.render(this.state, []);
    // 悔棋后旧记录已失效：用重放得到的完整事件流重建
    this.view.rebuildLog(this.fullEvents());
    this.options.onStateChange?.();
    return result.undone;
  }

  /** 用动作历史重放，得到完整事件流（供重建日志） */
  private fullEvents(): GameEvent[] {
    const record = replayActions(createInitialState(), this.actionHistory);
    return record.events as GameEvent[];
  }

  /** 当前对局模式 */
  getMode(): GameMode {
    return this.options.mode;
  }

  /**
   * 当前是否为观战。
   *
   * ⚠️ 以**运行时角色**为准，而不是入房意图（`options.spectator`）。
   *
   * 原因：YGOMobile 式机制下身份会变 ——
   * 想上桌但满座会被降级、坐着的人可以离桌、观战者可以上桌。
   * 只看入房意图的话，离桌后仍会被当成「不是观战」。
   */
  /* ---------- 房间流程（供大厅读取）---------- */

  /** 房间流程快照；非联机或未收到时为 null */
  getStage(): RoomStage | null {
    return this.stage;
  }

  /** 当前阶段（等待 / 猜拳 / 对局） */
  getPhase(): RoomStage['phase'] | null {
    return this.stage?.phase ?? null;
  }

  /** 座位显示名（null = 空座） */
  getSeatNames(): { seat1: string | null; seat2: string | null } {
    return { seat1: this.seat1Name, seat2: this.seat2Name };
  }

  /** 观战者显示名 */
  getSpectatorNames(): readonly string[] {
    return this.spectatorNames;
  }

  isSpectating(): boolean {
    if (this.options.mode !== 'online') return false;
    const role = this.online?.getRole();
    if (role !== undefined) return role === 'spectator';
    // 还没拿到服务器分配的角色时，退回入房意图
    return this.options.spectator === true;
  }

  /** 是否可以悔棋（供 UI 决定按钮状态） */
  canUndo(): boolean {
    return this.options.mode !== 'online' && this.actionHistory.length > 0;
  }

  /**
   * 联机动作流是否可用（供调试与测试）。
   *
   * 联机模式的历史来自服务器，不是本地 apply() —— 单独暴露便于断言。
   */
  getOnlineActions(): Action[] {
    return this.online?.getActions() ?? [];
  }

  /**
   * 导出本局存档（JSON 字符串）。
   *
   * 只导出动作序列 —— 局面由内核复算，不存冗余状态。
   */
  exportGame(): string {
    // 用 getActions() 而不是 actionHistory —— 联机时历史在 online 里
    const save = exportSave(this.getActions(), {
      playerA: 'A',
      playerB: this.options.mode === 'pve' ? `AI（${this.options.difficulty.name}）` : 'B',
      startedAt: this.startedAt,
      note:
        this.options.mode === 'online'
          ? `联机 · 房间 ${this.options.roomId ?? ''}`
          : this.options.mode === 'pve'
            ? '人机对战'
            : '双人对战',
    });
    return stringifySave(save);
  }

  /**
   * 导入存档并恢复到对应局面。
   *
   * 安全性：`parseSave` 会用内核完整重放一遍验证动作合法性，
   * 坏存档在这里被拒绝，不会让界面进入非法局面。
   *
   * @returns 成功时返回 null，失败时返回原因
   */
  importGame(json: string): string | null {
    const result = parseSave(json);
    if (!result.ok) return result.reason;

    // 导入意味着接管当前局面 —— 先退出 AI / 联机，避免它们继续写入
    this.cancelAi();
    if (this.options.mode === 'online') {
      this.online?.disconnect();
      this.online = null;
    }

    this.actionHistory = [...result.save.actions];
    this.startedAt = result.save.meta.startedAt ?? new Date().toISOString();
    this.state = result.record.final;
    this.view.render(this.state, []);
    // 导入后旧记录已失效：用重放得到的完整事件流重建
    this.view.rebuildLog(this.fullEvents());
    this.options.onStateChange?.();
    return null;
  }

  /** 联机客户端（测试可读） */
  getOnlineClient(): OnlineClient | null {
    return this.online;
  }

  /** 联机状态提示 */
  getOnlineStatus(): string {
    return this.onlineStatus;
  }

  /**
   * 主动断开联机，并切回「未连接」状态。
   *
   * 与 `setOptions({mode:'pvp'})` 的区别：那个会连模式一起换掉，
   * 而房间界面的「离开房间」只是想退出当前房间 ——
   * 用户很可能要换个房间号再进，不该被迫重选模式。
   *
   * 断开后 `getStage()` 返回 null，`syncScreen()` 据此回到加入房间表单。
   */
  disconnectOnline(): void {
    this.online?.disconnect();
    this.online = null;
    this.onlineStatus = 'idle';
    this.stage = null;
    this.seat1Name = null;
    this.seat2Name = null;
    this.spectatorNames = [];
    this.view.setOnlineStatus('idle');
    this.view.setRoomStage(null);
    this.options.onLobbyChange?.();
  }

  /**
   * 进入本地房间（双人 / 人机）。
   *
   * 与 `joinRoom()` 的区别：本地房间**没有服务器**，房间状态由
   * `LocalRoom` 在前端维护。这里只负责把「对局参数」交给棋局引擎：
   *
   *   - `local` → pvp，两人交替落子
   *   - `ai`    → pve，AI 执子方稍后由猜拳选边定
   *
   * AI 占中心格时，初始局面要预置那颗子 —— 传 `aiTakesCenter` 给 reset()。
   */
  setLocalRoom(opts: {
    kind: 'local' | 'ai';
    difficulty: 'easy' | 'normal' | 'hard' | 'expert';
    aiPlayer: Player;
    aiTakesCenter: boolean;
  }): void {
    // 先断开可能存在的联机连接，避免两套状态并存
    if (this.online) {
      this.online.disconnect();
      this.online = null;
    }
    this.onlineStatus = 'idle';
    this.stage = null;
    this.seat1Name = null;
    this.seat2Name = null;
    this.spectatorNames = [];
    this.view.setOnlineStatus('idle');
    this.view.setRoomStage(null);

    this.options = {
      ...this.options,
      mode: opts.kind === 'local' ? 'pvp' : 'pve',
      difficulty: DIFFICULTIES[opts.difficulty],
      aiPlayer: opts.aiPlayer,
      serverUrl: undefined,
      roomId: undefined,
    };

    // 记下是否要占中心，reset() 会用它构造初始局面
    this.aiTakesCenter = opts.aiTakesCenter;
    this.reset();
  }

  /**
   * 本地房间进入对局阶段时调用（猜拳结束 / 本地双人点开始）。
   *
   * @param firstPlayer 先手方（1 或 2）
   */
  startLocalGame(firstPlayer: Player): void {
    /*
     * AI 局的执子方就是「后手那一方」以外的位置 —— 由猜拳赢家选边决定：
     *   - 你选先手  → 你 = 1，AI = 2
     *   - 你选后手  → AI = 1，你 = 2
     *
     * 人类永远是座位 1（房主），所以 AI 的执子方 = firstPlayer === 1 ? 2 : 1。
     */
    const aiPlayer: Player = firstPlayer === 1 ? 2 : 1;

    if (this.options.mode === 'pve') {
      this.options = { ...this.options, aiPlayer };
    }

    /*
     * ⚠️ 让子的归属**必须**跟着 AI 的执子方走。
     *
     * 踩过的坑：`setLocalRoom` 时 aiPlayer 还是占位值 2，预置给了 2；
     * 等猜拳选边后 aiPlayer 可能变成 1，`reset()` 就会把中心格预置给 1
     * —— 等于「你白占中心」，AI#4 的让子反过来帮了你。
     *
     * 所以这里显式把 handicap 钉在**当前** aiPlayer 上。
     */
    this.reset(aiPlayer);
    this.maybeTriggerAi();
  }

  /** 连接联机服务器 */
  private connectOnline(): void {
    this.online?.disconnect();

    const url = this.options.serverUrl;
    const roomId = this.options.roomId;
    const playerId = this.options.playerId;
    if (!url || !roomId || !playerId) {
      this.onlineStatus = '联机参数不完整';
      this.view.setOnlineStatus('error', '联机参数不完整');
      return;
    }

    this.online = new OnlineClient(url, roomId, playerId, {
      onState: (state) => {
        this.state = state;
        this.view.render(this.state, []);
      },
      onStatus: (status, detail) => {
        this.onlineStatus = detail ?? status;
        this.view.setOnlineStatus(status, detail);
      },
      onRejected: (reason) => {
        this.view.addLog('error', '动作被拒绝：' + reason);
      },
      onOpponent: (online) => {
        this.view.addLog('info', online ? '对手已上线' : '对手已离线');
      },
      onRole: (role, downgraded) => {
        this.view.setSelfRole(role);
        // 提示文案由外部（main.ts）决定 —— view.ts 不持有提示条
        this.options.onRoleChange?.(role, downgraded);
        this.options.onLobbyChange?.();
      },
      onSeats: (s1, s2, n1, n2) => {
        this.seat1Name = n1;
        this.seat2Name = n2;
        this.view.setSeatLayout(s1, s2, n1, n2);
        this.options.onStateChange?.();
        this.options.onLobbyChange?.();
      },
      onSpectators: (_spectators, names) => {
        // 观战条显示在状态条上方（不写进走子记录，避免刷屏）
        this.view.setSelfName(this.options.playerId ?? '');
        /*
         * ⚠️ 身份用 `isSpectating()`（读运行时角色）而不是 options.spectator。
         *
         * 用入房意图的话：满座被降级、坐着的人离桌，这两种情况下
         * 意图仍是 play，观战条会被错误地渲染成「玩家视角」，
         * 「观战中 · 只读」徽章就不会出现。
         */
        this.spectatorNames = names;
        this.view.setSpectators(names, this.isSpectating());
        this.options.onLobbyChange?.();
      },
      onStage: (stage) => {
        this.stage = stage;
        this.view.setRoomStage(stage);
        this.options.onLobbyChange?.();
      },
      onDiverged: (detail) => {
        this.view.addLog('error', '状态分歧：' + detail);
      },
    }, this.options.spectator === true);
    this.online.connect();
  }

  /**
   * 切换对局选项。
   *
   * ⚠️ **只在真正变化时才重开**。
   *
   * 原来的实现无条件 reset()，而联机模式下 reset 会重建 WebSocket。
   * 界面上一连串控件变化（如 fill 各输入框 + selectOption）会触发多次
   * change，于是连接被反复重建 —— 最后一次重建时 socket 还在 CONNECTING，
   * 玩家的点击进了待发队列却迟迟发不出去。
   *
   * 这里比较关键字段，完全没变就什么也不做。
   */
  setOptions(next: Partial<GameOptions>): void {
    const prev = this.options;
    const merged: GameOptions = { ...prev, ...next };

    // ⚠️ 比较的字段必须与 GameOptions 里会影响到对局的字段一致。
    // 漏掉任何一个（例如 spectator），该字段的修改就会被「无变化」吞掉。
    const unchanged =
      prev.mode === merged.mode &&
      prev.aiPlayer === merged.aiPlayer &&
      prev.difficulty === merged.difficulty &&
      prev.serverUrl === merged.serverUrl &&
      prev.roomId === merged.roomId &&
      prev.playerId === merged.playerId &&
      prev.spectator === merged.spectator;

    if (unchanged) return;

    this.cancelAi();
    this.options = merged;
    this.reset();
  }

  private handleCellClick(board: BoardIndex, cell: CellIndex): void {
    if (this.aiThinking) return; // AI 思考时不接受输入
    if (this.isSpectating()) return; // 观战者不能落子
    if (awaitingDesignation(this.state)) {
      // 待指定状态：点击宫内任意空格 = 选这个宫
      this.handleBoardClick(board);
      return;
    }
    this.apply({ type: 'drop', board, cell });
  }

  private handleBoardClick(board: BoardIndex): void {
    if (this.aiThinking) return;
    if (this.isSpectating()) return;
    if (!awaitingDesignation(this.state)) return;
    this.apply({ type: 'designate', player: this.state.chooser as Player, board });
  }

  /**
   * 待指定阶段：指定一个宫（程序化入口）。
   *
   * 界面上是「点宫容器」触发的，但测试与无障碍场景需要一个不依赖 DOM 的通道。
   * 校验与 `handleBoardClick` 一致 —— 观战者、非待指定阶段都拒绝。
   */
  designateBoard(player: Player, board: BoardIndex): void {
    if (this.aiThinking) return;
    if (this.isSpectating()) return;
    if (!awaitingDesignation(this.state)) return;
    // 只有该宫的占领者能指定
    if (this.state.chooser !== player) return;
    this.apply({ type: 'designate', player, board });
  }

  private apply(action: Action): void {
    // 联机模式：**本地不预演**。动作发给服务器，等广播回来再更新状态。
    // 理由：服务器权威。若本地先改了状态，两端就会不一致。
    if (this.options.mode === 'online') {
      this.online?.submit(action);
      return;
    }

    try {
      const result = applyAction(this.state, action);
      this.state = result.state;
      // 只有**内核接受**的动作才进历史。
      // 非法动作在 catch 里被丢弃，历史因此始终可重放。
      this.actionHistory.push(action);
      this.view.render(this.state, result.events);
      this.options.onStateChange?.();
    } catch {
      // 非法动作：静默忽略（UI 已通过 disabled / 高亮表达可落点范围）
      return;
    }
    this.maybeTriggerAi();
  }

  /**
   * 若轮到 AI 决策，就启动思考。
   *
   * 用 setTimeout 让出主线程：搜索是 CPU 密集的，
   * 直接同步跑会卡住界面（专家难度可能几百毫秒到数秒）。
   */
  private maybeTriggerAi(): void {
    if (this.options.mode !== 'pve') return;
    if (this.state.status !== 'playing') return;
    if (decider(this.state) !== this.options.aiPlayer) return;
    if (this.aiTimer !== null) return;

    this.aiThinking = true;
    this.view.setAiThinking(true);

    this.aiTimer = window.setTimeout(() => {
      this.aiTimer = null;
      this.aiThinking = false;
      this.view.setAiThinking(false);

      const turn = chooseAiMove(this.state, this.options.aiPlayer, this.options.difficulty);
      if (turn.action) {
        this.apply(turn.action);
      } else {
        // AI 无法决策（例如决策权在别人手上）——不该发生，防御性处理
        this.view.render(this.state, []);
      }
    }, 30);
  }

  private cancelAi(): void {
    if (this.aiTimer !== null) {
      window.clearTimeout(this.aiTimer);
      this.aiTimer = null;
    }
    this.aiThinking = false;
  }
}
