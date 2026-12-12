/**
 * 九宫 Plus · 规则内核 —— 类型定义
 *
 * 本文件所有类型都必须是**纯 JSON 可序列化**的（无 Map / Set / 类实例），
 * 这是联机对战与 AI 对手的前提（见 docs/decisions-tech-stack.md R-4）。
 */

/** 玩家：A = 1，B = 2 */
export type Player = 1 | 2;

/** 子棋盘编号 1–9（与 docs/RULES.md R1.3 一致：左下 1，行优先） */
export type BoardIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** 格位编号 1–9（与子棋盘同构，见 R1.4） */
export type CellIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** 格子内容：0 = 空，1 = A，2 = B */
export type CellState = 0 | Player;

/**
 * 宫归属：0 = 未结束，1 = A 占领，2 = B 占领，3 = 平局宫。
 * 3 是「平局宫」标记，见 R4.5 / R4.6。
 */
export type Owner = 0 | Player | 3;

/** 平局宫标记 */
export const DRAW_BOARD = 3 as const;

/** 对局状态 */
export type GameStatus = 'playing' | 'won' | 'count-won' | 'draw';

/**
 * 规则内核的完整状态。
 *
 * 全部字段可 JSON 序列化；`cells` 是长度 81 的扁平数组，
 * 索引 = (board - 1) * 9 + (cell - 1)。
 */
export interface GameState {
  /** 81 格内容，扁平存储 */
  readonly cells: readonly number[];
  /** 9 个宫的归属，索引 0–8 对应宫 1–9 */
  readonly owners: readonly number[];
  /** 当前行棋方 */
  readonly turn: Player;
  /**
   * 强制落子的宫号；0 = 无强制。
   * 见 R3.4：目标宫可落子时必须落在其中。
   */
  readonly forced: number;
  /**
   * 有权指定落点宫的玩家；0 = 无待指定。
   * 见 R5.1：目标宫被占领时，由**该宫占领者**指定。
   */
  readonly chooser: number;
  /** 是否已走过第一手（首手禁中心格，见 R3.3） */
  readonly firstMoveDone: boolean;
  /** 对局状态 */
  readonly status: GameStatus;
  /** 胜者；仅当 status 为 'won' / 'count-won' 时有意义 */
  readonly winner: Player | null;
  /** 已落子手数 */
  readonly moveCount: number;
  /** PRNG 状态（用于可确定性重放，见 R-4） */
  readonly rngState: number;
}

/** 行棋方可以发起的动作 */
export type Action =
  /** 在某宫的某格落子 */
  | { readonly type: 'drop'; readonly board: BoardIndex; readonly cell: CellIndex }
  /**
   * 指定本手落在哪个宫（仅当 R5.1 触发时由占领者发出）。
   *
   * `player` 是**发起指定的人**，必须显式携带 —— 否则无法校验「只有占领者能指定」（R5.1）。
   * 引擎会用它与 `state.chooser` 比对。
   */
  | { readonly type: 'designate'; readonly player: Player; readonly board: BoardIndex };

/** 事件类型 */
export type GameEvent =
  /** 落子完成 */
  | { readonly type: 'move'; readonly player: Player; readonly board: BoardIndex; readonly cell: CellIndex }
  /** 子棋盘被占领（R4.2） */
  | { readonly type: 'capture'; readonly player: Player; readonly board: BoardIndex }
  /** 子棋盘判为平局宫（R4.5） */
  | { readonly type: 'board-draw'; readonly board: BoardIndex }
  /** 大棋盘 3 连，获胜（R6.1 / R6.2） */
  | { readonly type: 'win'; readonly player: Player; readonly reason: 'board-line' }
  /** 9 宫全结束，按占领数判胜（R6.3 / R6.4） */
  | { readonly type: 'win'; readonly player: Player; readonly reason: 'count' }
  /** 和棋（R6.4） */
  | { readonly type: 'draw'; readonly reason: 'count-tied' }
  /** 下一手被强制进入某宫（R3.1） */
  | { readonly type: 'force'; readonly board: BoardIndex }
  /** 需要某方指定落点宫（R5.1） */
  | { readonly type: 'designate-request'; readonly chooser: Player }
  /** 落点宫已确定（R5.4） */
  | { readonly type: 'designated'; readonly board: BoardIndex };

/** 一次动作的结果 */
export interface ActionResult {
  readonly state: GameState;
  readonly events: readonly GameEvent[];
}
