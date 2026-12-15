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

/* ------------------------------------------------------------------ *
 * 悔棋
 *
 * 实现方式：**从头重放去掉末尾若干步的动作**，而不是缓存历史状态。
 *
 * 为什么不用状态栈：
 *   - 缓存状态占内存，且容易与规则实现漂移（旧状态可能是旧规则算出来的）
 *   - 重放是 O(n)，一局最多几十步，开销可忽略
 *   - 只有一条代码路径，不必维护「状态栈与动作栈同步」这种易错结构
 *
 * ⚠️ 悔棋不是「回退一步」那么简单：本作的决策方可能不是行棋方
 *    （死宫重定向时由占领者指定）。所以不能按「步数除以 2」推，
 *    必须由调用方决定撤几步，内核只负责「撤 N 步后是什么状态」。
 * ------------------------------------------------------------------ */

/** 悔棋结果 */
export interface UndoResult {
  /** 撤销后的状态 */
  readonly state: GameState;
  /** 撤销后剩余的动作 */
  readonly actions: readonly Action[];
  /** 实际撤销的步数（可能少于请求的步数） */
  readonly undone: number;
}

/**
 * 从动作序列中撤销末尾 `steps` 步，返回撤销后的状态。
 *
 * - `steps` 超过实际步数时，撤到开局
 * - `steps <= 0` 时原样返回
 *
 * 纯函数：不修改传入的 `actions`。
 */
export function undoActions(
  actions: readonly Action[],
  steps: number,
): UndoResult {
  if (!Number.isFinite(steps) || steps <= 0) {
    return {
      state: replayToFinal(createInitialState(), actions),
      actions,
      undone: 0,
    };
  }

  const keep = Math.max(0, actions.length - Math.floor(steps));
  const remaining = actions.slice(0, keep);

  return {
    state: replayToFinal(createInitialState(), remaining),
    actions: remaining,
    undone: actions.length - keep,
  };
}

/**
 * 撤销到「决策方重新轮到 `player`」为止。
 *
 * 给界面的便利函数：决策方可能连续两次是同一人，
 * 也可能决策权在对手手上，所以「撤一步」未必能回到某个人的回合。
 *
 * @returns 撤销结果；若撤到开局仍不满足，返回开局
 */
export function undoToDecisionBy(
  actions: readonly Action[],
  player: Player,
): UndoResult {
  // 从**当前完整状态**开始检查，再逐次往前退。
  //
  // 必须包含 keep === actions.length 这一格：当前局面本身可能已经
  // 满足「由 player 决策」（例如死宫重定向后 chooser 就是该玩家）。
  // 若从 length-1 开始，就会跳过这一格，多撤一步 —— 那是错的。
  for (let keep = actions.length; keep >= 0; keep--) {
    const remaining = actions.slice(0, keep);
    const state = replayToFinal(createInitialState(), remaining);

    if (state.status !== 'playing') continue;

    // 决策方判定与 engine 保持一致：
    //   有待指定 → 该宫的占领者；否则 → 行棋方
    const decider = state.chooser !== 0 ? state.chooser : state.turn;
    if (decider === player) {
      return { state, actions: remaining, undone: actions.length - keep };
    }
  }

  return {
    state: createInitialState(),
    actions: [],
    undone: actions.length,
  };
}

/* ------------------------------------------------------------------ *
 * 回放帧
 *
 * 回放器需要「任意一步的局面」，而 replay() 只给终局。
 * 这里一次性算出所有帧，供播放器随机跳转（拖动进度条不用重算）。
 *
 * 一局最多几十步，每帧持有一个 GameState（81 个数字 + 9 个归属），
 * 内存开销可以忽略；换来的是跳转 O(1)。
 * ------------------------------------------------------------------ */

/** 回放中的一帧 */
export interface ReplayFrame {
  /** 第几步（0 = 开局，1 = 走了一步之后） */
  readonly index: number;
  /** 该步之后的局面 */
  readonly state: GameState;
  /** 该步产生的事件（开局帧为空） */
  readonly events: readonly GameEvent[];
  /** 该步的动作（开局帧为 null） */
  readonly action: Action | null;
  /** 该步的摘要文本（开局帧为「开局」） */
  readonly label: string;
}

/**
 * 把动作序列展开成回放帧。
 *
 * @param actions 完整动作序列
 * @returns 长度 = actions.length + 1 的帧数组，frames[0] 是开局
 */
export function replayFrames(actions: readonly Action[]): ReplayFrame[] {
  const frames: ReplayFrame[] = [
    {
      index: 0,
      state: createInitialState(),
      events: [],
      action: null,
      label: '开局',
    },
  ];

  let state = createInitialState();

  actions.forEach((action, i) => {
    const result = applyAction(state, action);
    state = result.state;
    frames.push({
      index: i + 1,
      state,
      events: result.events,
      action,
      label: describeAction(action),
    });
  });

  return frames;
}

/**
 * 取回放的第 `step` 步局面。
 *
 * 越界时夹到合法范围，不抛异常 —— 播放器拖动进度条时不应崩溃。
 */
export function replayToStep(actions: readonly Action[], step: number): ReplayFrame {
  const frames = replayFrames(actions);
  const clamped = Math.max(0, Math.min(frames.length - 1, Math.floor(step) || 0));
  return frames[clamped]!;
}
