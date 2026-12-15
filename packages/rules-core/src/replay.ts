/**
 * 九宫 Plus · 规则内核 —— 对局记录与重放
 *
 * 联机对战需要：服务器下发事件流，客户端本地复算校验（R-4）。
 * 本模块提供「动作序列 → 终局」的确定性重放能力。
 */

import type { Action, ActionResult, BoardIndex, CellIndex, GameEvent, GameState, Player } from './types.js';
import { applyAction, createInitialState } from './engine.js';

/**
 * 规则版本号。
 *
 * 规则一旦改动（新增/修改 R 条目），必须提升此版本，
 * 以便识别「用旧规则打出的存档」。规则书见 `docs/RULES.md`。
 */
export const RULES_VERSION = '1.0';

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

/* ------------------------------------------------------------------ *
 * 存档格式（可导出 / 导入的纯 JSON）
 *
 * 设计要点：
 *   - **只存动作，不存中间状态** —— 状态可由内核确定性复算，
 *     存全量状态既占空间又可能与实现版本漂移。
 *   - 带 `version` 与 `rulesVersion`，便于将来规则变更时识别旧存档。
 *   - 带 `meta`（可选），用于保存对局双方、时间等展示信息。
 * ------------------------------------------------------------------ */

/** 当前存档格式版本 */
export const RECORD_FORMAT_VERSION = 1;

/** 存档元信息（可选，仅供展示） */
export interface RecordMeta {
  /** 对局 A 方名称 */
  readonly playerA?: string;
  /** 对局 B 方名称 */
  readonly playerB?: string;
  /** 开始时间（ISO 8601） */
  readonly startedAt?: string;
  /** 备注 */
  readonly note?: string;
}

/** 可导出的对局存档 —— 纯 JSON，无类实例 */
export interface GameSave {
  /** 存档格式版本 */
  readonly version: number;
  /** 生成此存档时的规则版本 */
  readonly rulesVersion: string;
  /** 元信息 */
  readonly meta: RecordMeta;
  /** 动作序列（不含 seq，按数组顺序重放） */
  readonly actions: readonly Action[];
}

/**
 * 把一局对局导出为存档。
 *
 * @param actions 实际发生的动作序列
 * @param meta    可选元信息
 */
export function exportSave(
  actions: readonly Action[],
  meta: RecordMeta = {},
): GameSave {
  return {
    version: RECORD_FORMAT_VERSION,
    rulesVersion: RULES_VERSION,
    meta,
    actions: [...actions],
  };
}

/** 导入结果 */
export type ImportResult =
  | { readonly ok: true; readonly save: GameSave; readonly record: GameRecord }
  | { readonly ok: false; readonly reason: string };

/**
 * 从存档复算对局。
 *
 * 这是**存档有效性的唯一判据**：能被内核完整重放、且不抛异常，
 * 才算合法存档。仅仅 JSON 结构正确是不够的 —— 动作可能非法。
 */
export function importSave(raw: unknown): ImportResult {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: '存档不是对象' };
  }

  const candidate = raw as Partial<GameSave>;

  if (typeof candidate.version !== 'number') {
    return { ok: false, reason: '缺少 version 字段' };
  }
  if (candidate.version > RECORD_FORMAT_VERSION) {
    return {
      ok: false,
      reason: `存档版本 ${candidate.version} 高于本程序支持的 ${RECORD_FORMAT_VERSION}`,
    };
  }
  if (!Array.isArray(candidate.actions)) {
    return { ok: false, reason: '缺少 actions 数组' };
  }

  const actions = candidate.actions as Action[];

  let record: GameRecord;
  try {
    record = replay(createInitialState(), actions);
  } catch (e) {
    return {
      ok: false,
      reason: `存档中的动作无法重放：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  return {
    ok: true,
    save: {
      version: candidate.version,
      rulesVersion: candidate.rulesVersion ?? 'unknown',
      meta: candidate.meta ?? {},
      actions,
    },
    record,
  };
}

/** 把存档序列化为 JSON 字符串（缩进 2，便于人工查看与 diff） */
export function stringifySave(save: GameSave): string {
  return JSON.stringify(save, null, 2);
}

/** 从 JSON 字符串解析存档 */
export function parseSave(json: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return {
      ok: false,
      reason: `JSON 解析失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return importSave(parsed);
}
