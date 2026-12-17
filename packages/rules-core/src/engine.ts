/**
 * 九宫 Plus · 规则内核 —— 判定与状态转移
 *
 * 本文件是**纯函数**：不读时钟、不读随机源、不碰 IO、不修改入参。
 * 所有条目标注的 R 编号对应 docs/RULES.md v1.0。
 *
 * 这是「联机可确定性重放」与「AI 可独立验证」的基础（R-4 / R-5）。
 */

import type {
  Action,
  ActionResult,
  BoardIndex,
  CellIndex,
  GameEvent,
  GameState,
  Owner,
  Player,
} from './types.js';
import { DRAW_BOARD } from './types.js';

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/**
 * 大棋盘 8 条胜利线（R6.1）。
 * 宫号为 1–9，与 R1.3 编号一致。
 */
export const BOARD_LINES: readonly (readonly BoardIndex[])[] = [
  [7, 8, 9],
  [4, 5, 6],
  [1, 2, 3],
  [7, 4, 1],
  [8, 5, 2],
  [9, 6, 3],
  [7, 5, 3],
  [1, 5, 9],
] as const;

/**
 * 子棋盘内部 8 条连线。
 * 格位编号 1–9 与宫号同构（R1.4），所以线的形状与大棋盘一致。
 */
export const CELL_LINES: readonly (readonly CellIndex[])[] = [
  [1, 2, 3],
  [4, 5, 6],
  [7, 8, 9],
  [1, 4, 7],
  [2, 5, 8],
  [3, 6, 9],
  [1, 5, 9],
  [3, 5, 7],
] as const;

/** 中心宫中心格 —— 首手禁落点（R3.3） */
export const FORBIDDEN_FIRST_CELL = { board: 5, cell: 5 } as const;

/* ------------------------------------------------------------------ *
 * 索引换算
 * ------------------------------------------------------------------ */

/** 宫 1–9 + 格 1–9 → 扁平下标 0–80 */
export function cellIndex(board: BoardIndex, cell: CellIndex): number {
  return (board - 1) * 9 + (cell - 1);
}

/** 扁平下标 0–80 → 宫 1–9 + 格 1–9 */
export function decodeCellIndex(index: number): { board: BoardIndex; cell: CellIndex } {
  const board = (Math.floor(index / 9) + 1) as BoardIndex;
  const cell = ((index % 9) + 1) as CellIndex;
  return { board, cell };
}

/* ------------------------------------------------------------------ *
 * 初始状态
 * ------------------------------------------------------------------ */

/**
 * 开局预置（handicap）。
 *
 * 用于「AI 天生占有某格」这类让子局 —— 该格从一开始就属于指定方，
 * **不算一步棋**（`moveCount` 仍为 0、`turn` 不变）。
 *
 * 为什么不走「让 AI 先落一手」：
 * 那样会让 AI 白得一步先手，与「猜拳定先后」冲突。
 * 预置是「局面初始化」，与走子顺序无关。
 */
export interface OpeningSetup {
  /**
   * 预置的棋子：宫 → 格 → 归属方。
   *
   * 目前只用于单格让子（如中心宫中心格），但结构上支持多格。
   */
  readonly presets?: readonly { readonly board: BoardIndex; readonly cell: CellIndex; readonly owner: Player }[];
}

/**
 * 创建初始局面。
 *
 * @param rngState 随机数种子（确定性重放用，不要随手改）
 * @param setup    开局预置（让子局）。省略即标准空盘。
 */
export function createInitialState(rngState = 0x9e3779b9, setup?: OpeningSetup): GameState {
  /*
   * 先在**可变数组**上做预置，最后一次性给只读的 GameState ——
   * GameState.cells / owners 是 readonly（状态不可变约定），
   * 但构造过程中需要写，所以先建普通数组。
   */
  const cells = new Array<number>(81).fill(0);
  const owners = new Array<number>(9).fill(0);

  /*
   * 应用预置。
   *
   * ⚠️ 只改 cells，**不动** turn / moveCount / firstMoveDone ——
   * 预置是「棋盘上本来就有这颗子」，不是「有人走过一步」。
   * 否则 AI#4 会让 AI 白得一手，与猜拳定先后冲突。
   */
  for (const p of setup?.presets ?? []) {
    cells[cellIndex(p.board, p.cell)] = p.owner;
  }

  /*
   * 预置后检查是否已有一方在某宫连成线。
   *
   * 单格让子（中心格）不可能连成线，但多格让子的配置有可能，
   * 这时该宫应直接判给那一方 —— 与正常落子后的判定保持一致。
   */
  for (let b = 1; b <= 9; b++) {
    for (const player of [1, 2] as const) {
      const won = CELL_LINES.some((line) =>
        line.every((c) => cells[cellIndex(b as BoardIndex, c)] === player),
      );
      if (won) owners[b - 1] = player;
    }
  }

  return {
    cells,
    owners,
    turn: 1,
    forced: 0,
    chooser: 0,
    firstMoveDone: false,
    status: 'playing',
    winner: null,
    moveCount: 0,
    rngState,
  };
}

/** 中心宫中心格的让子配置（AI#4 及以上用） */
export function centerHandicap(owner: Player): OpeningSetup {
  return { presets: [{ board: 5 as BoardIndex, cell: 5 as CellIndex, owner }] };
}

/* ------------------------------------------------------------------ *
 * 查询
 * ------------------------------------------------------------------ */

/** 该宫是否仍可落子：未结束且还有空格（R4.3 / R4.6） */
export function isPlayable(state: GameState, board: BoardIndex): boolean {
  if (state.owners[board - 1] !== 0) return false;
  for (let cell = 1; cell <= 9; cell++) {
    if (state.cells[cellIndex(board, cell as CellIndex)] === 0) return true;
  }
  return false;
}

/** 所有仍可落子的宫（R4.3 / R4.6） */
export function playableBoards(state: GameState): BoardIndex[] {
  const out: BoardIndex[] = [];
  for (let b = 1; b <= 9; b++) {
    if (isPlayable(state, b as BoardIndex)) out.push(b as BoardIndex);
  }
  return out;
}

/** 子棋盘内是否已连成 3 子（R4.1） */
export function hasCellLine(state: GameState, board: BoardIndex, player: Player): boolean {
  for (const line of CELL_LINES) {
    if (line.every((c) => state.cells[cellIndex(board, c)] === player)) return true;
  }
  return false;
}

/** 大棋盘上该方是否已连成 3 宫（R6.1） */
export function hasBoardLine(state: GameState, player: Player): boolean {
  for (const line of BOARD_LINES) {
    if (line.every((b) => state.owners[b - 1] === player)) return true;
  }
  return false;
}

/** 9 个宫是否全部结束（R6.3） */
export function allBoardsDone(state: GameState): boolean {
  return state.owners.every((o) => o !== 0);
}

/** 双方占领数（R6.3；平局宫不计入，见 R6.5） */
export function captureCounts(state: GameState): { a: number; b: number } {
  let a = 0;
  let b = 0;
  for (const o of state.owners) {
    if (o === 1) a++;
    else if (o === 2) b++;
  }
  return { a, b };
}

/**
 * 当前行棋方允许落子的宫集合。
 *
 * - 有待指定（R5.1）：必须先指定，返回空数组
 * - 有强制（R3.4）：只能是该宫
 * - 否则：全部活宫（R3.3 首手 / R5.7 平局宫重定向）
 */
export function legalBoards(state: GameState): BoardIndex[] {
  if (state.chooser !== 0) return [];
  if (state.forced !== 0) {
    const b = state.forced as BoardIndex;
    return isPlayable(state, b) ? [b] : playableBoards(state);
  }
  return playableBoards(state);
}

/** 当前是否处在「等待某方指定落点宫」的状态（R5.1） */
export function awaitingDesignation(state: GameState): boolean {
  return state.chooser !== 0;
}

/* ------------------------------------------------------------------ *
 * 动作合法性
 * ------------------------------------------------------------------ */

export class IllegalMoveError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'IllegalMoveError';
  }
}

/** 校验一次落子是否合法。不合法则抛 IllegalMoveError。 */
export function assertDropLegal(
  state: GameState,
  player: Player,
  board: BoardIndex,
  cell: CellIndex,
): void {
  if (state.status !== 'playing') {
    throw new IllegalMoveError('对局已结束', 'GAME_OVER');
  }
  if (player !== state.turn) {
    throw new IllegalMoveError(`不是 ${player} 的回合`, 'NOT_YOUR_TURN');
  }
  if (state.chooser !== 0) {
    throw new IllegalMoveError('有待指定状态，必须先指定（R5.1）', 'AWAITING_DESIGNATION');
  }
  if (!isPlayable(state, board)) {
    throw new IllegalMoveError(`宫 ${board} 是死宫（R7.2）`, 'DEAD_BOARD');
  }
  if (state.cells[cellIndex(board, cell)] !== 0) {
    throw new IllegalMoveError(`格 ${board}-${cell} 已有子（R7.1）`, 'CELL_OCCUPIED');
  }
  if (state.forced !== 0 && board !== state.forced) {
    throw new IllegalMoveError(`本手被强制进宫 ${state.forced}（R3.4）`, 'FORCED_BOARD_MISMATCH');
  }
  if (!state.firstMoveDone && board === FORBIDDEN_FIRST_CELL.board && cell === FORBIDDEN_FIRST_CELL.cell) {
    throw new IllegalMoveError('首手禁中心格（R3.3）', 'FORBIDDEN_FIRST_CELL');
  }
}

/** 校验一次指定是否合法。不合法则抛 IllegalMoveError。 */
export function assertDesignationLegal(
  state: GameState,
  player: Player,
  board: BoardIndex,
): void {
  if (state.status !== 'playing') {
    throw new IllegalMoveError('对局已结束', 'GAME_OVER');
  }
  if (state.chooser === 0) {
    throw new IllegalMoveError('当前不处于待指定状态', 'NO_DESIGNATION_PENDING');
  }
  if (state.chooser !== player) {
    throw new IllegalMoveError(`只有 ${state.chooser} 有权指定，不是 ${player}`, 'NOT_CHOOSER');
  }
  if (!isPlayable(state, board)) {
    throw new IllegalMoveError(`宫 ${board} 不可落子，不能指定（R5.4）`, 'DEAD_BOARD');
  }
}

/* ------------------------------------------------------------------ *
 * 状态转移
 * ------------------------------------------------------------------ */

/**
 * 应用一个动作。
 *
 * 纯函数：返回新状态与事件流，不修改入参。
 * 联机场景下，服务器跑权威版本，客户端用同一份状态机复算校验（R-4）。
 */
export function applyAction(state: GameState, action: Action): ActionResult {
  if (action.type === 'designate') {
    return applyDesignate(state, action.player, action.board);
  }
  return applyDrop(state, action.board, action.cell);
}

/**
 * 尝试应用一个动作；非法则返回 null（不抛异常）。
 *
 * 给「需要枚举/试探」的场景用 —— 例如 AI 搜索要评估每个候选着法，
 * 不能因为某一个候选非法就让整个搜索崩掉。
 */
export function tryApplyAction(state: GameState, action: Action): ActionResult | null {
  try {
    return applyAction(state, action);
  } catch {
    return null;
  }
}

/** 落子（R3 / R4 / R6 结算 + 路由） */
function applyDrop(state: GameState, board: BoardIndex, cell: CellIndex): ActionResult {
  assertDropLegal(state, state.turn, board, cell);

  const player = state.turn;
  const cells = state.cells.slice();
  cells[cellIndex(board, cell)] = player;

  const owners = state.owners.slice();
  const events: GameEvent[] = [{ type: 'move', player, board, cell }];

  // --- 1) 子棋盘结算（R4.2 / R4.5）---
  let owner: Owner = owners[board - 1] as Owner;
  if (owner === 0) {
    const probe = { ...state, cells } as GameState;
    if (hasCellLine(probe, board, player)) {
      owner = player;
      events.push({ type: 'capture', player, board });
    } else {
      let full = true;
      for (let c = 1; c <= 9; c++) {
        if (cells[cellIndex(board, c as CellIndex)] === 0) {
          full = false;
          break;
        }
      }
      if (full) {
        owner = DRAW_BOARD;
        events.push({ type: 'board-draw', board });
      }
    }
    owners[board - 1] = owner;
  }

  const afterCapture: GameState = {
    ...state,
    cells,
    owners,
    firstMoveDone: true,
    moveCount: state.moveCount + 1,
  };

  // --- 2) 大棋盘胜负判定（R6.1 / R6.2 / R6.3 / R6.4）---
  if (hasBoardLine(afterCapture, player)) {
    events.push({ type: 'win', player, reason: 'board-line' });
    return {
      state: { ...afterCapture, status: 'won', winner: player, forced: 0, chooser: 0 },
      events,
    };
  }

  if (allBoardsDone(afterCapture)) {
    const { a, b } = captureCounts(afterCapture);
    if (a > b) {
      events.push({ type: 'win', player: 1, reason: 'count' });
      return { state: { ...afterCapture, status: 'count-won', winner: 1, forced: 0, chooser: 0 }, events };
    }
    if (b > a) {
      events.push({ type: 'win', player: 2, reason: 'count' });
      return { state: { ...afterCapture, status: 'count-won', winner: 2, forced: 0, chooser: 0 }, events };
    }
    events.push({ type: 'draw', reason: 'count-tied' });
    return { state: { ...afterCapture, status: 'draw', winner: null, forced: 0, chooser: 0 }, events };
  }

  // --- 3) 下一手路由（R3.1 / R5.1 / R5.7）---
  const target = cell;
  const next = (player === 1 ? 2 : 1) as Player;
  const targetOwner = afterCapture.owners[target - 1] as Owner;

  let forced: number;
  let chooser: number;

  if (targetOwner === 0 && isPlayable(afterCapture, target)) {
    // 目标宫仍可落子 → 强制进入（R3.1 / R3.4）
    forced = target;
    chooser = 0;
    events.push({ type: 'force', board: target });
  } else if (targetOwner === 1 || targetOwner === 2) {
    // 目标宫已被占领 → 由占领者指定（R5.1 / R5.3）
    forced = 0;
    chooser = targetOwner;
    events.push({ type: 'designate-request', chooser: targetOwner });
  } else {
    // 目标宫是平局宫 → 无占领者可指定，行棋方自选（R5.7）
    forced = 0;
    chooser = next;
    events.push({ type: 'designate-request', chooser: next });
  }

  return {
    state: { ...afterCapture, turn: next, forced, chooser },
    events,
  };
}

/** 指定落点宫（R5.1 / R5.4） */
function applyDesignate(state: GameState, player: Player, board: BoardIndex): ActionResult {
  assertDesignationLegal(state, player, board);

  return {
    state: { ...state, forced: board, chooser: 0 },
    events: [{ type: 'designated', board }],
  };
}

/* ------------------------------------------------------------------ *
 * 便捷封装
 * ------------------------------------------------------------------ */

/**
 * 落子（默认由当前行棋方执行）。
 * 返回新状态与事件流。
 */
export function drop(
  state: GameState,
  board: BoardIndex,
  cell: CellIndex,
): ActionResult {
  return applyDrop(state, board, cell);
}

/**
 * 指定落点宫。
 *
 * `player` 是**发起者**，必须显式传入：R5.1 规定只有该宫的占领者有指定权，
 * 引擎据此校验 `player === state.chooser`。
 */
export function designate(
  state: GameState,
  player: Player,
  board: BoardIndex,
): ActionResult {
  return applyDesignate(state, player, board);
}

/** 对局是否已结束 */
export function isOver(state: GameState): boolean {
  return state.status !== 'playing';
}

/**
 * 当前决策方。
 *
 * ⚠️ 本作的决策方**不一定等于行棋方**（这是与 Ultimate Tic-Tac-Toe 的关键差异）：
 *   - 有待指定（`chooser !== 0`）→ 决策方是**该宫的占领者**，可能是对手
 *   - 否则 → 决策方就是行棋方
 *
 * 这个函数被 AI 搜索、联机权限校验、信令判定共同使用，
 * 放在内核里保证只有一份实现（曾经在 ai/ 与 server/ 各抄过一份）。
 */
export function decider(state: GameState): Player {
  return state.chooser !== 0 ? (state.chooser as Player) : state.turn;
}
