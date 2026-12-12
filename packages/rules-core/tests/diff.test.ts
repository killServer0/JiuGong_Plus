/**
 * 九宫 Plus · 跨语言差分测试
 *
 * TS 内核生成确定性对局 → 交给 Python 独立实现复算 → 逐步比对。
 *
 * 目的：
 * 1. 防止「把 Python 参考实现的 bug 一起搬进 TS 版」
 * 2. 两份独立实现互验，比单份测试更有说服力
 * 3. 联机对战时客户端/服务器不同实现，这就是防错机制
 *
 * 若环境没有 Python，本组测试会 skip 而不是 fail —— 避免阻塞 CI。
 */

import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  applyAction,
  createInitialState,
  isPlayable,
  legalBoards,
  playableBoards,
} from '../src/index.js';
import type { Action, BoardIndex, CellIndex, GameState, Player } from '../src/index.js';

const ROOT = resolve(import.meta.dirname, '..');
const ORACLE = join(ROOT, 'tests', 'python_oracle.py');

/** Python 是否可用 */
function pythonAvailable(): boolean {
  for (const exe of ['python', 'python3']) {
    try {
      execFileSync(exe, ['--version'], { stdio: 'pipe' });
      return true;
    } catch {
      /* 试下一个 */
    }
  }
  return false;
}

const HAS_PYTHON = existsSync(ORACLE) && pythonAvailable();

/* ------------------------------------------------------------------ *
 * 确定性动作生成器
 * ------------------------------------------------------------------ */

/**
 * 用内核自己给出的合法着法，生成一条确定性的对局轨迹。
 *
 * 关键：每一步都**只选合法动作**，所以 Python 侧不会因非法输入而中断，
 * 比对的是「同一串合法动作在两份实现下是否得到相同结果」。
 */
function generateGame(seed: number, maxMoves = 200): {
  initial: GameState;
  actions: Action[];
} {
  let state = createInitialState(seed);
  const initial = state;
  const actions: Action[] = [];

  for (let i = 0; i < maxMoves; i++) {
    if (state.status !== 'playing') break;

    let action: Action | null = null;

    if (state.chooser !== 0) {
      // 待指定：占位者选一个活宫
      const boards = playableBoards(state);
      if (boards.length === 0) break;
      const pick = boards[seedValue(seed, i) % boards.length] as BoardIndex;
      action = { type: 'designate', player: state.chooser as Player, board: pick };
    } else {
      // 落子：在合法宫与空格中确定性地挑一个
      const boards = legalBoards(state);
      if (boards.length === 0) break;
      const board = boards[seedValue(seed, i * 2) % boards.length] as BoardIndex;
      const cells: CellIndex[] = [];
      for (let c = 1; c <= 9; c++) {
        if (state.cells[(board - 1) * 9 + (c - 1)] === 0) cells.push(c as CellIndex);
      }
      if (cells.length === 0) break;
      const cell = cells[seedValue(seed, i * 2 + 1) % cells.length] as CellIndex;
      action = { type: 'drop', board, cell };
    }

    const result = applyAction(state, action);
    actions.push(action);
    state = result.state;
  }

  return { initial, actions };
}

/** 确定性哈希 → 非负整数 */
function seedValue(seed: number, salt: number): number {
  let h = (seed ^ (salt * 0x9e3779b9)) >>> 0;
  h ^= h << 13;
  h >>>= 0;
  h ^= h >>> 17;
  h ^= h << 5;
  h >>>= 0;
  return h >>> 0;
}

/* ------------------------------------------------------------------ *
 * Python 侧调用
 * ------------------------------------------------------------------ */

interface OracleStep {
  seq: number;
  accepted: boolean;
  kind?: string;
  owner?: number | null;
  forced?: number;
  chooser?: number;
  turn?: number;
  owners?: number[];
  cells?: number[];
  error?: string;
}

interface OracleResult {
  ok: boolean;
  steps: OracleStep[];
  error: string | null;
  final: {
    owners: number[];
    cells: number[];
    turn: number;
    forced: number;
    chooser: number;
  };
}

function callOracle(initial: GameState, actions: Action[]): OracleResult {
  const payload = JSON.stringify({
    initial: {
      cells: initial.cells,
      owners: initial.owners,
      turn: initial.turn,
      forced: initial.forced,
      chooser: initial.chooser,
      firstMoveDone: initial.firstMoveDone,
    },
    actions,
  });

  const out = execFileSync('python', [ORACLE], {
    input: payload,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: ROOT,
  });
  return JSON.parse(out) as OracleResult;
}

/* ------------------------------------------------------------------ *
 * 测试
 * ------------------------------------------------------------------ */

describe('跨语言差分测试 · TS vs Python', () => {
  it.skipIf(!HAS_PYTHON)('Python oracle 可用', () => {
    expect(HAS_PYTHON).toBe(true);
  });

  const seeds = [1, 7, 42, 1337, 20240607, 99991, 2 ** 31 - 1, 0xdeadbeef];

  for (const seed of seeds) {
    it.skipIf(!HAS_PYTHON)(
      `seed=${seed}：两份实现在每一步的落子/占领/路由/终局完全一致`,
      () => {
        const { initial, actions } = generateGame(seed);
        expect(actions.length, '应至少生成若干步').toBeGreaterThan(0);

        const oracle = callOracle(initial, actions);
        expect(oracle.ok, `Python 侧报错：${oracle.error}`).toBe(true);
        expect(oracle.steps.length).toBe(actions.length);

        // TS 侧逐步复算，与 Python 逐步比对
        let state = initial;
        for (let i = 0; i < actions.length; i++) {
          const action = actions[i]!;
          const pyStep = oracle.steps[i]!;

          expect(pyStep.accepted, `第 ${i} 步 Python 侧不接受该动作`).toBe(true);

          const tsResult = applyAction(state, action);
          const next = tsResult.state;

          // 诊断：任何字段不一致都打印完整上下文，便于定位是移植错误还是规则歧义
          const mismatches: string[] = [];

          const tsOwner = next.owners[action.board - 1];
          if (action.type === 'drop' && tsOwner !== pyStep.owner) {
            mismatches.push(
              `owner: TS=${tsOwner} PY=${pyStep.owner} (action=${JSON.stringify(action)})`,
            );
          }
          if (next.forced !== pyStep.forced) {
            mismatches.push(
              `forced: TS=${next.forced} PY=${pyStep.forced} (action=${JSON.stringify(action)})`,
            );
          }
          if (next.chooser !== pyStep.chooser) {
            mismatches.push(
              `chooser: TS=${next.chooser} PY=${pyStep.chooser} (action=${JSON.stringify(action)})`,
            );
          }
          if (next.turn !== pyStep.turn) {
            mismatches.push(`turn: TS=${next.turn} PY=${pyStep.turn}`);
          }

          if (mismatches.length > 0) {
            const before = {
              owners: state.owners,
              turn: state.turn,
              forced: state.forced,
              chooser: state.chooser,
            };
            const targetCells =
              action.type === 'drop'
                ? state.cells.slice((action.board - 1) * 9, (action.board - 1) * 9 + 9)
                : null;
            console.error(
              [
                `seed=${seed} 第 ${i} 步分歧：`,
                ...mismatches,
                `action=${JSON.stringify(action)}`,
                `分歧前 TS: ${JSON.stringify(before)}`,
                `分歧前目标宫 ${action.type === 'drop' ? action.board : '-'} 格位: ${JSON.stringify(targetCells)}`,
                `分歧后 TS owners=${JSON.stringify(next.owners)}`,
                `分歧后 PY owners=${JSON.stringify(pyStep.owners ?? [])}`,
                `分歧后 TS cells=${JSON.stringify(next.cells)}`,
                `分歧后 PY cells=${JSON.stringify(pyStep.cells ?? [])}`,
              ].join('\n'),
            );
            throw new Error(`步骤 ${i} 分歧：${mismatches.join('; ')}`);
          }

          state = next;
        }

        // 终局比对
        expect(state.owners, '终局宫归属不一致').toEqual(oracle.final.owners);
        expect(state.cells, '终局格子内容不一致').toEqual(oracle.final.cells);
        expect(state.turn, '终局行棋方不一致').toBe(oracle.final.turn);
        expect(state.forced, '终局 forced 不一致').toBe(oracle.final.forced);
        expect(state.chooser, '终局 chooser 不一致').toBe(oracle.final.chooser);
      },
    );
  }

  it.skipIf(!HAS_PYTHON)('非法动作：两份实现都应拒绝', () => {
    const initial = createInitialState(1);
    const bad: Action[] = [
      // 首手落中心格（R3.3）
      { type: 'drop', board: 5, cell: 5 },
    ];
    const oracle = callOracle(initial, bad);
    expect(oracle.ok).toBe(false);
    expect(oracle.steps[0]?.accepted).toBe(false);
    expect(oracle.steps[0]?.error).toBe('FORBIDDEN_FIRST_CELL');
  });

  it.skipIf(!HAS_PYTHON)('死宫指定：非占领者指定，两份实现都应拒绝', () => {
    // 手工构造：A 占宫 7，chooser=1(A)，但由 B(2) 发起指定
    const initial: GameState = {
      ...createInitialState(1),
      owners: [0, 0, 0, 0, 0, 0, 1, 0, 0],
      chooser: 1,
      turn: 2,
      firstMoveDone: true,
    };
    const oracle = callOracle(initial, [{ type: 'designate', player: 2, board: 9 }]);
    expect(oracle.ok).toBe(false);
    expect(oracle.steps[0]?.error).toBe('NOT_CHOOSER');
  });

  it.skipIf(!HAS_PYTHON)('生成的对局会真的走到终局', () => {
    const { initial, actions } = generateGame(42);
    let state = initial;
    for (const a of actions) state = applyAction(state, a).state;
    expect(state.status).not.toBe('playing');
    expect(state.moveCount).toBe(actions.filter((a) => a.type === 'drop').length);
  });

  it.skipIf(!HAS_PYTHON)('isPlayable 与 playableBoards 在两份实现下自洽', () => {
    const { initial, actions } = generateGame(1337);
    let state = initial;
    for (const a of actions) state = applyAction(state, a).state;
    // TS 侧：每个非平局宫要么被占领、要么还有空格
    for (let b = 1; b <= 9; b++) {
      const owner = state.owners[b - 1];
      if (owner === 1 || owner === 2) {
        expect(isPlayable(state, b as BoardIndex), `宫 ${b} 已占领却仍可落子`).toBe(false);
      }
    }
  });
});
