/**
 * 九宫 Plus · 房间号解析
 *
 * ## 一个字段决定一切
 *
 * 房间号不只是「房间名」，它还决定**对局模式**：
 *
 * | 房间号 | 模式 | 说明 |
 * |---|---|---|
 * | `BD` | 本地双人 | A、B 两个人在同一台机器上，**不猜拳** |
 * | `AI` | 人机（普通） | 等效 `AI#1` |
 * | `AI#0` | 人机 · 简单 | |
 * | `AI#1` | 人机 · 普通 | |
 * | `AI#2` | 人机 · 困难 | |
 * | `AI#3` | 人机 · 专家 | |
 * | `AI#4` 及以上 | 人机 · 专家（占中心） | AI 开局占中心宫的中心格 |
 * | 其他任意 | 联机对战 | 走 WebSocket |
 *
 * ## 为什么用房间号而不是下拉框
 *
 * 下拉框 + 房间号是两份输入，两者都要对才能进对局 ——
 * 选了「联机」却填 `BD` 该听谁的？现在只有一份输入，歧义消失。
 *
 * 与 YGOMobile 的思路一致：一个房间号进去，进去之后是什么局由房号定。
 */

/**
 * 难度档位键名。
 *
 * 注意不是 `Difficulty` —— 那是 DIFFICULTIES 的**值**类型（含 name/depth/…），
 * 而这里要的是键（'easy' | 'normal' | 'hard' | 'expert'）。
 */
export type DifficultyKey = 'easy' | 'normal' | 'hard' | 'expert';

/** 对局模式 */
export type RoomMode = 'local' | 'ai' | 'online';

/** 解析结果 */
export interface ParsedRoom {
  /** 原始输入（已 trim） */
  readonly raw: string;
  readonly mode: RoomMode;
  /** 人机模式的难度档位（local / online 时为 null） */
  readonly difficulty: DifficultyKey | null;
  /** 人机模式的难度显示名（用于界面提示） */
  readonly difficultyName: string | null;
  /** AI 序号：0 起。local / online 时为 null */
  readonly aiIndex: number | null;
  /**
   * AI 是否开局占中心宫的中心格。
   *
   * `AI#4` 及以上为 true —— 这是比「专家」更硬的对手：
   * 中心宫（宫 5）的中心格（格 5）预置给 AI，等于先手一步。
   */
  readonly aiTakesCenter: boolean;
  /** 是否需要猜拳定先后手。**只有本地双人不用** */
  readonly needsRps: boolean;
  /** 解析失败的原因（仅非法输入时有值） */
  readonly error: string | null;
}

/** 本地双人房间号 */
export const LOCAL_ROOM = 'BD';

/** 人机房间号前缀 */
export const AI_ROOM_PREFIX = 'AI';

/** 难度档位顺序：序号 → 难度 */
const AI_LADDER: readonly { difficulty: DifficultyKey; name: string }[] = [
  { difficulty: 'easy', name: '简单' },
  { difficulty: 'normal', name: '普通' },
  { difficulty: 'hard', name: '困难' },
  { difficulty: 'expert', name: '专家' },
];

/**
 * 序号 → 难度。
 *
 * 0 简单 / 1 普通 / 2 困难 / 3 专家 / 4+ 仍是专家（但占中心，见 aiTakesCenter）。
 */
export function difficultyOf(index: number): { difficulty: DifficultyKey; name: string } {
  const clamped = Math.max(0, Math.min(index, AI_LADDER.length - 1));
  return AI_LADDER[clamped]!;
}

/**
 * 解析房间号。
 *
 * 大小写不敏感（`bd`、`ai#2` 都认），但返回值里保留原始输入。
 */
export function parseRoom(input: string): ParsedRoom {
  const raw = input.trim();
  const upper = raw.toUpperCase();

  /* ---------- 空 ---------- */
  if (upper === '') {
    return fail(raw, '请填写房间号（BD = 双人，AI = 人机，其他 = 联机）');
  }

  /* ---------- 本地双人 ---------- */
  if (upper === LOCAL_ROOM) {
    return {
      raw,
      mode: 'local',
      difficulty: null,
      difficultyName: null,
      aiIndex: null,
      aiTakesCenter: false,
      // 同一台机器上两个人交替落子，没有「谁先手」的争议 —— 不用猜拳
      needsRps: false,
      error: null,
    };
  }

  /* ---------- 人机 ---------- */
  if (upper.startsWith(AI_ROOM_PREFIX)) {
    const rest = upper.slice(AI_ROOM_PREFIX.length);

    // 纯 "AI" → 默认普通（序号 1）
    if (rest === '') {
      const d = difficultyOf(1);
      return {
        raw,
        mode: 'ai',
        difficulty: d.difficulty,
        difficultyName: d.name,
        aiIndex: 1,
        aiTakesCenter: false,
        // 和 AI 打也要猜拳 —— 人类不该因为「对手是电脑」就白拿先手
        needsRps: true,
        error: null,
      };
    }

    // 必须形如 #N
    const m = /^#(\d+)$/.exec(rest);
    if (!m) {
      return fail(raw, `AI 房号格式是 AI 或 AI#数字（如 AI#0），收到 ${raw}`);
    }

    const index = Number(m[1]);
    if (!Number.isSafeInteger(index)) {
      return fail(raw, 'AI 序号太大');
    }

    const d = difficultyOf(index);
    return {
      raw,
      mode: 'ai',
      difficulty: d.difficulty,
      difficultyName: d.name,
      aiIndex: index,
      // 4 及以上：开局占中心宫的中心格
      aiTakesCenter: index >= 4,
      needsRps: true,
      error: null,
    };
  }

  /* ---------- 联机 ---------- */
  return {
    raw,
    mode: 'online',
    difficulty: null,
    difficultyName: null,
    aiIndex: null,
    aiTakesCenter: false,
    needsRps: true,
    error: null,
  };
}

function fail(raw: string, error: string): ParsedRoom {
  return {
    raw,
    mode: 'online',
    difficulty: null,
    difficultyName: null,
    aiIndex: null,
    aiTakesCenter: false,
    needsRps: true,
    error,
  };
}

/**
 * 给用户看的房间类型说明（表单里那行提示）。
 */
export function describeRoom(p: ParsedRoom): string {
  if (p.error) return p.error;
  switch (p.mode) {
    case 'local':
      return '本地双人对战 · 同一台机器上两人交替落子（不用猜拳）';
    case 'ai':
      return p.aiTakesCenter
        ? `人机对战 · ${p.difficultyName ?? ''}（AI 开局占中心宫的中心格）`
        : `人机对战 · ${p.difficultyName ?? ''}`;
    case 'online':
      return '联机对战 · 需要对手用同一房间号进来';
  }
}
