/**
 * 九宫 Plus · 规则内核 —— 变异测试
 *
 * 目的：证明「场景测试」真的能捕获缺陷。
 *
 * 背景（实测教训）：上一轮 Python 版首版场景测试全部通过，
 * 但注入 4 个缺陷后**仍然全绿**——因为测试自己在代码里重写了路由逻辑，
 * 等于「测试复现了实现而非调用实现」。
 *
 * 本文件逐个注入缺陷，断言每种缺陷都能让测试变红。
 * 任何一条变异「存活」（注入后测试仍绿）= 测试有盲区 = 本测试失败。
 */

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const ENGINE = join(ROOT, 'src', 'engine.ts');

/**
 * 统一行尾为 LF 后再做字符串匹配。
 *
 * 否则在 Windows 检出（CRLF）时，多行 find 串匹配不到，
 * 注入的缺陷实际没有应用，测试"通过"纯属假象 —— 变异存活。
 */
const toLF = (s: string): string => s.replace(/\r\n/g, '\n');
const ORIGINAL = toLF(readFileSync(ENGINE, 'utf8'));

/** 每个变异：名字、原文、替换文、预期失败的测试关键词 */
interface Mutation {
  readonly name: string;
  readonly find: string;
  readonly replace: string;
  /** 期望由哪个 describe/it 捕获（用于归因，不参与断言） */
  readonly expectHint: string;
}

const MUTATIONS: readonly Mutation[] = [
  {
    name: 'M1 删除首手禁中心格',
    find: `  if (!state.firstMoveDone && board === FORBIDDEN_FIRST_CELL.board && cell === FORBIDDEN_FIRST_CELL.cell) {
    throw new IllegalMoveError('首手禁中心格（R3.3）', 'FORBIDDEN_FIRST_CELL');
  }`,
    replace: `  // MUTANT: 首手限制被删除`,
    expectHint: 'R3.3',
  },
  {
    name: 'M2 死宫路由权错归行棋方（退化成标准 UTT）',
    find: `    forced = 0;
    chooser = targetOwner;
    events.push({ type: 'designate-request', chooser: targetOwner });`,
    replace: `    forced = 0;
    chooser = next; // MUTANT: 错归行棋方
    events.push({ type: 'designate-request', chooser: next });`,
    expectHint: 'R5 死宫重定向',
  },
  {
    name: 'M3 平局宫不做特殊重定向',
    find: `    forced = 0;
    chooser = next;
    events.push({ type: 'designate-request', chooser: next });`,
    replace: `    forced = 0;
    chooser = 0; // MUTANT: 平局宫漏掉 R5.7
    events.push({ type: 'designate-request', chooser: 0 as never });`,
    expectHint: 'R5.7',
  },
  {
    name: 'M4 终局不比占领数，直接判平局',
    find: `    const { a, b } = captureCounts(afterCapture);
    if (a > b) {
      events.push({ type: 'win', player: 1, reason: 'count' });
      return { state: { ...afterCapture, status: 'count-won', winner: 1, forced: 0, chooser: 0 }, events };
    }
    if (b > a) {
      events.push({ type: 'win', player: 2, reason: 'count' });
      return { state: { ...afterCapture, status: 'count-won', winner: 2, forced: 0, chooser: 0 }, events };
    }`,
    replace: `    // MUTANT: 不退化成标准 UTT 的「直接和棋」`,
    expectHint: 'R6.3',
  },
  {
    name: 'M5 占领后宫不封死（漏掉 R4.3）',
    find: `export function isPlayable(state: GameState, board: BoardIndex): boolean {
  if (state.owners[board - 1] !== 0) return false;`,
    replace: `export function isPlayable(state: GameState, board: BoardIndex): boolean {
  // MUTANT: 漏掉「已结束的宫不可落子」`,
    expectHint: 'R4.3',
  },
  {
    name: 'M6 删除强制落子校验（漏掉 R3.4）',
    find: `  if (state.forced !== 0 && board !== state.forced) {
    throw new IllegalMoveError(\`本手被强制进宫 \${state.forced}（R3.4）\`, 'FORCED_BOARD_MISMATCH');
  }`,
    replace: `  // MUTANT: 强制落子校验被删除`,
    expectHint: 'R3.4',
  },
  {
    name: 'M7 删除宫级 3 连判定（漏掉 R6.1）',
    find: `export function hasBoardLine(state: GameState, player: Player): boolean {
  for (const line of BOARD_LINES) {
    if (line.every((b) => state.owners[b - 1] === player)) return true;
  }
  return false;
}`,
    replace: `export function hasBoardLine(_state: GameState, _player: Player): boolean {
  return false; // MUTANT
}`,
    expectHint: 'R6.1',
  },
  {
    name: 'M8 指定权限校验被绕过（任何人可指定）',
    find: `  if (state.chooser !== player) {
    throw new IllegalMoveError(\`只有 \${state.chooser} 有权指定，不是 \${player}\`, 'NOT_CHOOSER');
  }`,
    replace: `  // MUTANT: 指定权限校验被删除`,
    expectHint: 'R5.1',
  },
];

/** 解析 vitest 入口：优先用模块解析，回退到 node_modules 直路径 */
function resolveVitestEntry(): string {
  try {
    const req = createRequire(join(ROOT, 'package.json'));
    return req.resolve('vitest/vitest.mjs');
  } catch {
    // 回退一：包内 node_modules
    const direct = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    if (existsSync(direct)) return direct;

    // 回退二：pnpm 的 .pnpm 布局
    const pnpmDir = join(ROOT, '..', 'node_modules', '.pnpm');
    try {
      for (const d of readdirSync(pnpmDir)) {
        if (d.startsWith('vitest@')) {
          const candidate = join(pnpmDir, d, 'node_modules', 'vitest', 'vitest.mjs');
          if (existsSync(candidate)) return candidate;
        }
      }
    } catch {
      /* pnpm 布局不存在，继续往下 */
    }

    throw new Error('无法解析 vitest 入口，请确认已执行 pnpm install');
  }
}

/** 跑一次主测试套件（使用当前源码） */
function probeSuite(): { passed: boolean; output: string } {
  const vitestEntry = resolveVitestEntry();
  try {
    const out = execFileSync(
      process.execPath,
      [vitestEntry, 'run', '--config', join(ROOT, 'vitest.config.ts'), '--root', ROOT],
      { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' },
    );
    return { passed: true, output: out };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { passed: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

afterAll(() => {
  writeFileSync(ENGINE, ORIGINAL, 'utf8');
});

describe('变异测试 —— 证明场景测试能捕获缺陷', () => {
  it('基线：未变异时主测试套件应全绿', () => {
    const r = probeSuite();
    expect(r.passed, `基线就红了，说明源码有问题：\n${r.output.slice(-3000)}`).toBe(true);
  });

  for (const m of MUTATIONS) {
    it(`${m.name}（期望被 ${m.expectHint} 捕获）`, () => {
      expect(ORIGINAL.includes(m.find), `变异原文未找到，变异无法应用：\n${m.find.slice(0, 120)}`).toBe(true);

      const mutated = ORIGINAL.replace(m.find, m.replace);
      writeFileSync(ENGINE, mutated, 'utf8');
      try {
        const r = probeSuite();
        // 关键断言：注入缺陷后，测试**必须变红**
        expect(r.passed, `⚠️ 变异存活！注入「${m.name}」后测试仍然全绿 —— 说明测试有盲区（很可能测试复现了实现）`).toBe(false);
      } finally {
        writeFileSync(ENGINE, ORIGINAL, 'utf8');
      }
    }, 120_000);
  }
});
