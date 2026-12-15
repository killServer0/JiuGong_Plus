/**
 * 九宫 Plus · 规则内核 —— 存档格式变异测试
 *
 * 目的：证明 `save.test.ts` 真能抓住存档逻辑的缺陷。
 *
 * 存档是**用户数据**，最危险的缺陷是「坏存档被静默接受」：
 * 用户导入了损坏的文件，程序不报错，但复算出的局面是错的。
 * 所以这里注入的全部是「放松校验」类缺陷。
 */

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const REPLAY = join(ROOT, 'src', 'replay.ts');

const toLF = (s: string): string => s.replace(/\r\n/g, '\n');
const ORIGINAL_TEXT = readFileSync(REPLAY, 'utf8');
const ORIGINAL = toLF(ORIGINAL_TEXT);

interface Mutation {
  readonly name: string;
  readonly find: string;
  readonly replace: string;
}

const MUTATIONS: readonly Mutation[] = [
  {
    name: 'SM1 不检查版本上限（旧程序静默接受新存档）',
    find: `  if (candidate.version > RECORD_FORMAT_VERSION) {
    return {
      ok: false,
      reason: \`存档版本 \${candidate.version} 高于本程序支持的 \${RECORD_FORMAT_VERSION}\`,
    };
  }`,
    replace: `  // MUTANT: 版本检查被删除`,
  },
  {
    name: 'SM2 不检查 version 字段存在',
    find: `  if (typeof candidate.version !== 'number') {
    return { ok: false, reason: '缺少 version 字段' };
  }`,
    replace: `  // MUTANT: version 存在性检查被删除`,
  },
  {
    name: 'SM3 不检查 actions 是数组',
    find: `  if (!Array.isArray(candidate.actions)) {
    return { ok: false, reason: '缺少 actions 数组' };
  }`,
    replace: `  // MUTANT: actions 类型检查被删除`,
  },
  {
    name: 'SM4 重放失败时吞掉异常（坏存档静默通过）',
    find: `  let record: GameRecord;
  try {
    record = replay(createInitialState(), actions);
  } catch (e) {
    return {
      ok: false,
      reason: \`存档中的动作无法重放：\${e instanceof Error ? e.message : String(e)}\`,
    };
  }`,
    replace: `  // MUTANT: 异常被吞，坏存档会被当作合法
  const record: GameRecord = { initial: createInitialState(), actions: [], final: createInitialState(), events: [] };`,
  },
  {
    name: 'SM5 导出不复制动作数组（外部改动污染存档）',
    find: `    actions: [...actions],`,
    replace: `    actions: actions as Action[], // MUTANT: 未复制`,
  },
  {
    name: 'SM6 JSON 解析失败时抛出而非返回错误',
    find: `  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return {
      ok: false,
      reason: \`JSON 解析失败：\${e instanceof Error ? e.message : String(e)}\`,
    };
  }`,
    replace: `  // MUTANT: 不捕获 JSON 错误
  const parsed: unknown = JSON.parse(json);`,
  },
  {
    name: 'SM7 非对象输入未拦截',
    find: `  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: '存档不是对象' };
  }`,
    replace: `  // MUTANT: 对象类型检查被删除`,
  },
  {
    name: 'UM1 撤步时 keep 算错（少撤一步）',
    find: `  const keep = Math.max(0, actions.length - Math.floor(steps));`,
    replace: `  const keep = Math.max(0, actions.length - Math.floor(steps) - 1); // MUTANT`,
  },
  {
    name: 'UM2 悔棋不重放，直接返回初始状态',
    find: `  return {
    state: replayToFinal(createInitialState(), remaining),
    actions: remaining,
    undone: actions.length - keep,
  };`,
    replace: `  // MUTANT: 不重放，直接给初始状态
  return { state: createInitialState(), actions: remaining, undone: actions.length - keep };`,
  },
  {
    name: 'UM3 撤销后未截断 actions（历史与状态不一致）',
    find: `  const remaining = actions.slice(0, keep);`,
    replace: `  const remaining = actions.slice(0); // MUTANT: 未截断`,
  },
  {
    name: 'UM4 决策方判定忽略 chooser（按 turn 算）',
    find: `    const decider = state.chooser !== 0 ? state.chooser : state.turn;
    if (decider === player) {`,
    replace: `    const decider = state.turn; // MUTANT: 忽略 chooser
    if (decider === player) {`,
  },
  {
    name: 'UM5 负数步数当成有效撤销',
    find: `  if (!Number.isFinite(steps) || steps <= 0) {`,
    replace: `  if (!Number.isFinite(steps)) { // MUTANT: 漏掉 <= 0 判断`,
  },
  {
    name: 'RM1 帧的 state 用终点而非该步状态（帧与动作错位）',
    find: `    frames.push({
      index: i + 1,
      state,
      events: result.events,`,
    replace: `    frames.push({
      index: i + 1,
      state: replayToFinal(createInitialState(), actions), // MUTANT
      events: result.events,`,
  },
  {
    name: 'RM2 开局帧不是空局面（多塞了第一步）',
    find: `      index: 0,
      state: createInitialState(),
      events: [],`,
    replace: `      index: 0,
      state: applyAction(createInitialState(), actions[0] ?? { type: 'drop', board: 1, cell: 1 }).state, // MUTANT
      events: [],`,
  },
  {
    name: 'RM3 replayToStep 不夹紧上界（越界直接取到 undefined）',
    find: `  const clamped = Math.max(0, Math.min(frames.length - 1, Math.floor(step) || 0));
  return frames[clamped]!;`,
    replace: `  const clamped = Math.max(0, Math.floor(step) || 0); // MUTANT: 不夹上界
  return frames[clamped]!;`,
  },
  {
    name: 'RM4 replayToStep 不夹紧下界（负数下标）',
    find: `  const clamped = Math.max(0, Math.min(frames.length - 1, Math.floor(step) || 0));`,
    replace: `  const clamped = Math.min(frames.length - 1, Math.floor(step) || 0); // MUTANT: 不夹下界`,
  },
  {
    name: 'RM5 帧不记录动作',
    find: `      action,
      label: describeAction(action),`,
    replace: `      action: null, // MUTANT
      label: describeAction(action),`,
  },
];

function resolveVitestEntry(): string {
  try {
    const req = createRequire(join(ROOT, 'package.json'));
    return req.resolve('vitest/vitest.mjs');
  } catch {
    const direct = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    if (existsSync(direct)) return direct;
    throw new Error('无法解析 vitest 入口');
  }
}

/** 只跑存档测试，返回是否全部通过 */
function probeSaveSuite(): { passed: boolean; output: string } {
  try {
    const out = execFileSync(
      process.execPath,
      [resolveVitestEntry(), 'run', 'tests/save.test.ts', 'tests/undo.test.ts', 'tests/replay.test.ts', '--root', ROOT],
      { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' },
    );
    return { passed: true, output: out };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { passed: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

afterAll(() => {
  writeFileSync(REPLAY, ORIGINAL_TEXT, 'utf8');
});

describe('存档变异测试 —— 证明 save.test.ts 有效', () => {
  it('基线：未变异时存档测试全绿', () => {
    const r = probeSaveSuite();
    expect(r.passed, `基线就红了：\n${r.output.slice(-2000)}`).toBe(true);
  });

  for (const m of MUTATIONS) {
    it(`${m.name}`, () => {
      expect(ORIGINAL.includes(m.find), `变异原文未找到：\n${m.find.slice(0, 120)}`).toBe(true);

      // 全部替换，避免只改到第一处
      const mutated = ORIGINAL.split(m.find).join(m.replace);
      writeFileSync(REPLAY, mutated, 'utf8');
      try {
        const r = probeSaveSuite();
        expect(
          r.passed,
          `⚠️ 变异存活！注入「${m.name}」后存档测试仍全绿 —— 测试有盲区`,
        ).toBe(false);
      } finally {
        writeFileSync(REPLAY, ORIGINAL_TEXT, 'utf8');
      }
    }, 120_000);
  }
});
