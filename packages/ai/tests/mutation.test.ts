/**
 * 九宫 Plus · AI —— 变异测试
 *
 * 目的：证明 `ai.test.ts` 真的能捕获缺陷。
 *
 * 本轮 AI 实现曾出过两个真实 bug，正是这类测试该抓的：
 *   1. negamax 符号翻转错位（视角没固定）→ 深度搜索退化成只看一步
 *   2. orderMoves 用 applyAction 试算 → 遇首手禁中心格直接抛异常崩掉
 *
 * 变异清单覆盖：符号方向、max/min 选择、评估各项、着法枚举、禁手规则。
 */

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SRC = join(ROOT, 'src');
const SEARCH = join(SRC, 'search.ts');
const EVAL = join(SRC, 'evaluate.ts');
const MOVES = join(SRC, 'moves.ts');

const ORIGINALS = new Map<string, string>([
  [SEARCH, readFileSync(SEARCH, 'utf8')],
  [EVAL, readFileSync(EVAL, 'utf8')],
  [MOVES, readFileSync(MOVES, 'utf8')],
]);

/** 统一行尾为 LF（Windows 检出是 CRLF，多行匹配会失效） */
const toLF = (s: string): string => s.replace(/\r\n/g, '\n');

function resolveVitestEntry(): string {
  try {
    const req = createRequire(join(ROOT, 'package.json'));
    return req.resolve('vitest/vitest.mjs');
  } catch {
    const direct = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    if (existsSync(direct)) return direct;
    throw new Error('无法解析 vitest 入口，请确认已执行 pnpm install');
  }
}

/** 跑一次 AI 测试套件，返回是否全部通过 */
function probeSuite(): { passed: boolean; output: string } {
  try {
    const out = execFileSync(
      process.execPath,
      [resolveVitestEntry(), 'run', '--config', join(ROOT, 'vitest.config.ts'), '--root', ROOT],
      { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' },
    );
    return { passed: true, output: out };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { passed: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

interface Mutation {
  readonly name: string;
  readonly file: string;
  readonly find: string;
  readonly replace: string;
}

const MUTATIONS: readonly Mutation[] = [
  {
    name: 'M1 搜索固定为「最大化」，忽略 min 分支',
    file: SEARCH,
    find: 'return decider(state) === rootPlayer;',
    replace: 'return true; // MUTANT: 忽略 min 分支',
  },
  {
    name: 'M2 搜索固定为「最小化」',
    file: SEARCH,
    find: 'return decider(state) === rootPlayer;',
    replace: 'return false; // MUTANT: 忽略 max 分支',
  },
  {
    name: 'M3 评估忽略宫级三连威胁',
    file: EVAL,
    find: 'score += countBigThreats(state, player, opponent) * WEIGHTS.bigThreat;',
    replace: 'score += 0; // MUTANT: 忽略宫级威胁',
  },
  {
    name: 'M4 评估忽略宫内三连威胁',
    file: EVAL,
    find: 'score += countCellThreats(state, player) * WEIGHTS.cellThreat;',
    replace: 'score += 0; // MUTANT: 忽略宫内威胁',
  },
  {
    name: 'M5 评估忽略占领数与路由权',
    file: EVAL,
    find: 'score += WEIGHTS.capture + WEIGHTS.routingPower;',
    replace: 'score += 0; // MUTANT: 忽略占领与路由权',
  },
  {
    name: 'M6 着法枚举不排除首手禁落点',
    file: MOVES,
    find: `      if (!state.firstMoveDone && board === FORBIDDEN_FIRST.board && cell === FORBIDDEN_FIRST.cell) {
        continue;
      }
      actions.push({ type: 'drop', board, cell });`,
    replace: '      actions.push({ type: "drop", board, cell }); // MUTANT: 漏掉首手禁手',
  },
  {
    name: 'M7 决策方忽略待指定权（永远认为是行棋方）',
    file: MOVES,
    find: 'return state.chooser !== 0 ? (state.chooser as Player) : state.turn;',
    replace: 'return state.turn; // MUTANT: 忽略指定权归属',
  },
  {
    name: 'M8 终局评估不再给终值',
    file: EVAL,
    find: 'return state.winner === player ? 1_000_000 : -1_000_000;',
    replace: 'return 0; // MUTANT: 终局不给终值',
  },
];

afterAll(() => {
  for (const [file, content] of ORIGINALS) writeFileSync(file, content, 'utf8');
});

describe('变异测试 —— 证明 AI 测试能捕获缺陷', () => {
  it('基线：未变异时 AI 测试应全绿', () => {
    const r = probeSuite();
    expect(r.passed, `基线就红了，说明源码有问题：\n${r.output.slice(-3000)}`).toBe(true);
  });

  for (const m of MUTATIONS) {
    it(`${m.name}`, () => {
      const original = toLF(ORIGINALS.get(m.file)!);
      expect(original.includes(m.find), `变异原文未找到：\n${m.find.slice(0, 120)}`).toBe(true);

      // 全部替换：缺陷要注入到**每一处**匹配点，只改一处会留下盲区
      const mutated = original.split(m.find).join(m.replace);
      writeFileSync(m.file, mutated, 'utf8');
      try {
        const r = probeSuite();
        expect(
          r.passed,
          `⚠️ 变异存活！注入「${m.name}」后测试仍然全绿 —— 说明这组测试有盲区`,
        ).toBe(false);
      } finally {
        writeFileSync(m.file, ORIGINAL_TEXT(m.file), 'utf8');
      }
    }, 120_000);
  }
});

/** 还原时用原始字节内容（保持与仓库一致） */
function ORIGINAL_TEXT(file: string): string {
  return ORIGINALS.get(file)!;
}
