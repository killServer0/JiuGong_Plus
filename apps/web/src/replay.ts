/**
 * 九宫 Plus · Web 宿主 —— 回放播放器
 *
 * 独立于 GameView 的只读棋盘：
 *   - 回放时棋盘**不可点击**，避免玩家把回放当成对局操作
 *   - 只依赖内核的 `replayFrames`，一行规则逻辑都没有
 *
 * 播放控制：上一步 / 下一步 / 播放 / 暂停 / 跳到开局 / 跳到最后 / 进度条拖动
 */

import { replayFrames } from '@jiugong/rules-core';
import type { Action, BoardIndex, CellIndex, GameState, Player, ReplayFrame } from '@jiugong/rules-core';
import { boardOrigin, cellOrigin, cssRow } from './view.js';

/** 宫在 DOM 里的顺序（与 GameView 一致，左下为宫 1） */
const BOARD_ORDER: BoardIndex[] = [7, 8, 9, 4, 5, 6, 1, 2, 3];
const CELL_ORDER: CellIndex[] = [7, 8, 9, 4, 5, 6, 1, 2, 3];

const MARK: Record<Player, string> = { 1: '✕', 2: '○' };
const PLAYER_LABEL: Record<Player, string> = { 1: 'A', 2: 'B' };

/** 播放速度档位（毫秒/步） */
const SPEEDS: readonly { label: string; ms: number }[] = [
  { label: '0.5×', ms: 1600 },
  { label: '1×', ms: 800 },
  { label: '2×', ms: 400 },
  { label: '4×', ms: 180 },
];

/** 回放器对外接口 */
export interface ReplayPlayerOptions {
  /** 关闭回放时回调 */
  readonly onClose?: (() => void) | undefined;
  /** 面板标题（区分「本局」与「存档」） */
  readonly title?: string | undefined;
}

/**
 * 回放播放器。
 *
 * 用法：
 * ```ts
 * const player = new ReplayPlayer(container);
 * player.load(actions);   // 打开并渲染开局
 * player.next();          // 下一步
 * ```
 */
export class ReplayPlayer {
  private readonly root: HTMLElement;
  private readonly opts: ReplayPlayerOptions;

  private frames: ReplayFrame[] = [];
  private cursor = 0;
  private playing = false;
  private timer: number | null = null;
  private speedIndex = 1;

  private readonly cells = new Map<string, HTMLButtonElement>();
  private readonly boards = new Map<BoardIndex, HTMLDivElement>();

  private stepLabelEl!: HTMLElement;
  private descEl!: HTMLElement;
  private sliderEl!: HTMLInputElement;
  private playBtn!: HTMLButtonElement;
  private speedBtn!: HTMLButtonElement;
  private prevBtn!: HTMLButtonElement;
  private nextBtn!: HTMLButtonElement;

  constructor(root: HTMLElement, opts: ReplayPlayerOptions = {}) {
    this.root = root;
    this.opts = opts;
    this.build();
  }

  /** 载入动作序列并回到开局 */
  load(actions: readonly Action[]): void {
    this.stop();
    this.frames = replayFrames(actions);
    this.cursor = 0;

    this.sliderEl.min = '0';
    this.sliderEl.max = String(Math.max(0, this.frames.length - 1));
    this.sliderEl.value = '0';

    this.render();
  }

  /** 当前帧（测试可读） */
  getCurrent(): ReplayFrame | null {
    return this.frames[this.cursor] ?? null;
  }

  /** 总步数 */
  getTotalSteps(): number {
    return Math.max(0, this.frames.length - 1);
  }

  /** 当前步号 */
  getStep(): number {
    return this.cursor;
  }

  /** 是否正在播放 */
  isPlaying(): boolean {
    return this.playing;
  }

  /** 跳到指定步（会自动夹到合法范围） */
  seek(step: number): void {
    if (this.frames.length === 0) return;
    const clamped = Math.max(0, Math.min(this.frames.length - 1, Math.floor(step) || 0));
    this.cursor = clamped;
    this.sliderEl.value = String(clamped);
    this.render();
  }

  /** 下一步；已在末尾时暂停 */
  next(): void {
    if (this.cursor >= this.frames.length - 1) {
      this.stop();
      return;
    }
    this.seek(this.cursor + 1);
  }

  /** 上一步 */
  prev(): void {
    this.seek(this.cursor - 1);
  }

  /** 开始播放（到末尾自动停） */
  play(): void {
    if (this.frames.length <= 1) return;
    if (this.cursor >= this.frames.length - 1) this.seek(0);

    this.playing = true;
    this.syncControls();

    const tick = (): void => {
      if (!this.playing) return;
      if (this.cursor >= this.frames.length - 1) {
        this.stop();
        return;
      }
      this.seek(this.cursor + 1);
      this.timer = window.setTimeout(tick, SPEEDS[this.speedIndex]!.ms);
    };

    this.timer = window.setTimeout(tick, SPEEDS[this.speedIndex]!.ms);
  }

  /** 暂停 */
  stop(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.playing = false;
    this.syncControls();
  }

  /** 销毁（移除 DOM 与定时器） */
  destroy(): void {
    this.stop();
    this.root.replaceChildren();
  }

  /* ---------------------------------------------------------------- */

  private build(): void {
    const wrap = document.createElement('div');
    wrap.className = 'jg-replay';
    wrap.setAttribute('data-testid', 'replay-panel');

    // 顶栏
    const head = document.createElement('div');
    head.className = 'jg-replay-head';

    const title = document.createElement('strong');
    title.textContent = this.opts.title ?? '对局回放';

    this.stepLabelEl = document.createElement('span');
    this.stepLabelEl.className = 'jg-replay-step';
    this.stepLabelEl.setAttribute('data-testid', 'replay-step');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'jg-btn jg-btn--ghost';
    closeBtn.textContent = '关闭回放';
    closeBtn.setAttribute('data-testid', 'replay-close');
    closeBtn.addEventListener('click', () => {
      this.stop();
      this.opts.onClose?.();
    });

    head.append(title, this.stepLabelEl, closeBtn);

    // 只读棋盘
    const board = document.createElement('div');
    board.className = 'jg-replay-board';
    board.setAttribute('aria-label', '回放棋盘（只读）');

    for (const b of BOARD_ORDER) {
      const { row, col } = boardOrigin(b);
      // 复用主棋盘的宫结构（.jg-sub / .jg-sub-label），样式因此天然一致
      const boardEl = document.createElement('div');
      boardEl.className = 'jg-sub';
      boardEl.dataset['board'] = String(b);
      boardEl.setAttribute('data-testid', `replay-board-${b}`);
      boardEl.style.gridRow = String(cssRow(row, 3));
      boardEl.style.gridColumn = String(col + 1);

      for (const c of CELL_ORDER) {
        const { row: cr, col: cc } = cellOrigin(c);
        const cellEl = document.createElement('button');
        cellEl.type = 'button';
        cellEl.className = 'jg-cell';
        cellEl.disabled = true; // 回放只读
        cellEl.dataset['board'] = String(b);
        cellEl.dataset['cell'] = String(c);
        cellEl.setAttribute('data-testid', `replay-cell-${b}-${c}`);
        cellEl.style.gridRow = String(cssRow(cr, 3));
        cellEl.style.gridColumn = String(cc + 1);

        const mark = document.createElement('span');
        mark.className = 'jg-mark';
        cellEl.append(mark);

        this.cells.set(`${b}-${c}`, cellEl);
        boardEl.append(cellEl);
      }
      // 宫编号（与对局棋盘一致，方便对照）
      const boardLabel = document.createElement('span');
      boardLabel.className = 'jg-sub-label';
      boardLabel.textContent = String(b);
      boardEl.append(boardLabel);

      this.boards.set(b, boardEl);
      board.append(boardEl);
    }

    // 控制条
    const controls = document.createElement('div');
    controls.className = 'jg-replay-controls';

    const firstBtn = document.createElement('button');
    firstBtn.type = 'button';
    firstBtn.className = 'jg-btn';
    firstBtn.textContent = '⏮';
    firstBtn.title = '跳到开局';
    firstBtn.setAttribute('data-testid', 'replay-first');
    firstBtn.addEventListener('click', () => this.seek(0));

    this.prevBtn = document.createElement('button');
    this.prevBtn.type = 'button';
    this.prevBtn.className = 'jg-btn';
    this.prevBtn.textContent = '◀';
    this.prevBtn.title = '上一步';
    this.prevBtn.setAttribute('data-testid', 'replay-prev');
    this.prevBtn.addEventListener('click', () => {
      this.stop();
      this.prev();
    });

    this.playBtn = document.createElement('button');
    this.playBtn.type = 'button';
    this.playBtn.className = 'jg-btn jg-btn--primary';
    this.playBtn.textContent = '播放';
    this.playBtn.setAttribute('data-testid', 'replay-play');
    this.playBtn.addEventListener('click', () => {
      if (this.playing) this.stop();
      else this.play();
    });

    this.nextBtn = document.createElement('button');
    this.nextBtn.type = 'button';
    this.nextBtn.className = 'jg-btn';
    this.nextBtn.textContent = '▶';
    this.nextBtn.title = '下一步';
    this.nextBtn.setAttribute('data-testid', 'replay-next');
    this.nextBtn.addEventListener('click', () => {
      this.stop();
      this.next();
    });

    const lastBtn = document.createElement('button');
    lastBtn.type = 'button';
    lastBtn.className = 'jg-btn';
    lastBtn.textContent = '⏭';
    lastBtn.title = '跳到最后';
    lastBtn.setAttribute('data-testid', 'replay-last');
    lastBtn.addEventListener('click', () => this.seek(this.frames.length - 1));

    this.speedBtn = document.createElement('button');
    this.speedBtn.type = 'button';
    this.speedBtn.className = 'jg-btn';
    this.speedBtn.textContent = SPEEDS[this.speedIndex]!.label;
    this.speedBtn.setAttribute('data-testid', 'replay-speed');
    this.speedBtn.addEventListener('click', () => {
      this.speedIndex = (this.speedIndex + 1) % SPEEDS.length;
      this.speedBtn.textContent = SPEEDS[this.speedIndex]!.label;
      if (this.playing) {
        this.stop();
        this.play();
      }
    });

    controls.append(firstBtn, this.prevBtn, this.playBtn, this.nextBtn, lastBtn, this.speedBtn);

    // 进度条
    this.sliderEl = document.createElement('input');
    this.sliderEl.type = 'range';
    this.sliderEl.className = 'jg-replay-slider';
    this.sliderEl.min = '0';
    this.sliderEl.max = '0';
    this.sliderEl.value = '0';
    this.sliderEl.setAttribute('data-testid', 'replay-slider');
    this.sliderEl.setAttribute('aria-label', '回放进度');
    this.sliderEl.addEventListener('input', () => {
      this.stop();
      this.seek(Number(this.sliderEl.value));
    });

    // 当前步描述
    this.descEl = document.createElement('div');
    this.descEl.className = 'jg-replay-desc';
    this.descEl.setAttribute('data-testid', 'replay-desc');

    wrap.append(head, board, controls, this.sliderEl, this.descEl);
    this.root.replaceChildren(wrap);
  }

  private render(): void {
    const frame = this.frames[this.cursor];
    if (!frame) {
      this.stepLabelEl.textContent = '无对局';
      this.descEl.textContent = '';
      return;
    }

    this.renderBoard(frame.state);
    this.stepLabelEl.textContent = `第 ${frame.index} / ${this.getTotalSteps()} 步`;
    this.descEl.textContent =
      frame.index === 0 ? '开局' : `${frame.label}${this.describeEvents(frame)}`;
    this.syncControls();
  }

  /** 把该步事件翻成一句话（用于说明「发生了什么」而不只是「落在哪」） */
  private describeEvents(frame: ReplayFrame): string {
    const parts: string[] = [];
    for (const ev of frame.events) {
      switch (ev.type) {
        case 'capture':
          parts.push(`${PLAYER_LABEL[ev.player]} 占领宫 ${ev.board}`);
          break;
        case 'win':
          parts.push(`${PLAYER_LABEL[ev.player]} 获胜`);
          break;
        case 'draw':
          parts.push('和棋');
          break;
        case 'board-draw':
          parts.push(`宫 ${ev.board} 平局`);
          break;
        case 'designate-request':
          parts.push(`${PLAYER_LABEL[ev.chooser]} 获得指定权`);
          break;
        case 'force':
          parts.push(`强制进宫 ${ev.board}`);
          break;
        default:
          break;
      }
    }
    return parts.length > 0 ? ` —— ${parts.join('，')}` : '';
  }

  private renderBoard(state: GameState): void {
    for (const [key, el] of this.cells) {
      const [b, c] = key.split('-').map(Number) as [number, number];
      const v = state.cells[(b - 1) * 9 + (c - 1)] ?? 0;
      const mark = el.querySelector('.jg-mark');
      if (mark) mark.textContent = v === 0 ? '' : MARK[v as Player];
      el.dataset['owner'] = v === 0 ? '' : String(v);
    }

    for (const [b, el] of this.boards) {
      const owner = state.owners[b - 1] ?? 0;
      el.dataset['owner'] = owner === 0 ? '' : String(owner);
      el.classList.toggle('jg-sub--captured', owner !== 0);
    }
  }

  private syncControls(): void {
    const atStart = this.cursor <= 0;
    const atEnd = this.cursor >= this.frames.length - 1;

    this.prevBtn.disabled = atStart;
    this.nextBtn.disabled = atEnd;
    this.playBtn.textContent = this.playing ? '暂停' : '播放';
    this.playBtn.setAttribute('data-playing', this.playing ? 'true' : 'false');
  }
}
