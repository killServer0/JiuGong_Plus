/**
 * 九宫 Plus · 规则内核 —— 对局记录与重放
 *
 * 联机对战需要：服务器下发事件流，客户端本地复算校验（R-4）。
 * 本模块提供「动作序列 → 终局」的确定性重放能力。
 */

import type { Action, ActionResult, BoardIndex, CellIndex, GameEvent, GameState, Player } from './types.js';
import { applyAction, createInitialState } from './engine.js';

/** 动作记录：带序号，用于重放时对齐 */
export interface RecordedAction {
  readonly seq: number;
  readonly action: Action;
}

/** 一局完整记录 */
export interface GameRecord {
  readonly initial: GameState;
  readonly actions: readonly RecordedAction[];
  readonly final: GameState;
  readonly events: readonly GameEvent[];
}

/** 从初始状态开始，逐个应用动作，产出完整记录 */
export function replay(
  initial: GameState,
  actions: readonly Action[],
): GameRecord {
  let state = initial;
  const allEvents: GameEvent[] = [];
  const recorded: RecordedAction[] = [];

  actions.forEach((action, index) => {
    const result: ActionResult = applyAction(state, action);
    state = result.state;
    allEvents.push(...result.events);
    recorded.push({ seq: index, action });
  });

  return { initial, actions: recorded, final: state, events: allEvents };
}

/** 从初始状态重放并返回终局 */
export function replayToFinal(initial: GameState, actions: readonly Action[]): GameState {
  return replay(initial, actions).final;
}

/** 便于阅读的一步摘要 */
export function describeAction(action: Action): string {
  return action.type === 'drop'
    ? `落子 宫${action.board}·格${action.cell}`
    : `指定 宫${action.board}`;
}

/** 便捷构造：落子动作 */
export function dropAction(board: BoardIndex, cell: CellIndex): Action {
  return { type: 'drop', board, cell };
}

/** 便捷构造：指定动作（`player` 为发起者，必须是待指定的占领者） */
export function designateAction(player: Player, board: BoardIndex): Action {
  return { type: 'designate', player, board };
}

/** 默认初始状态（供重放使用） */
export function defaultInitialState(): GameState {
  return createInitialState();
}
