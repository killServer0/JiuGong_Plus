/**
 * 九宫 Plus · 规则内核 —— 对局存档测试
 *
 * 存档是用户数据，坏存档不能让程序崩。
 * 因此这里的重点不是「能导出」，而是：
 *   1. 导出的存档能被内核完整复算
 *   2. 各种坏数据都被**明确拒绝**且给出原因
 *   3. 版本不兼容时拒绝而不是静默错算
 */

import { describe, expect, it } from 'vitest';
import {
  RECORD_FORMAT_VERSION,
  RULES_VERSION,
  applyAction,
  createInitialState,
  exportSave,
  importSave,
  parseSave,
  replay,
  stringifySave,
} from '../src/index.js';
import type { Action } from '../src/index.js';

/** 打出一局真实的对局动作序列 */
function playRealGame(): Action[] {
  const actions: Action[] = [];
  let state = createInitialState();

  // 首手不能落 5-5（R3.3）
  const script: Action[] = [
    { type: 'drop', board: 1, cell: 1 },
    { type: 'drop', board: 1, cell: 2 },
    { type: 'drop', board: 2, cell: 1 },
  ];

  for (const action of script) {
    const result = applyAction(state, action);
    state = result.state;
    actions.push(action);
    if (state.status !== 'playing') break;
  }
  return actions;
}

describe('存档导出', () => {
  it('导出的存档带版本与规则版本', () => {
    const save = exportSave(playRealGame());
    expect(save.version).toBe(RECORD_FORMAT_VERSION);
    expect(save.rulesVersion).toBe(RULES_VERSION);
    expect(Array.isArray(save.actions)).toBe(true);
  });

  it('元信息可缺省，也可携带', () => {
    const bare = exportSave([]);
    expect(bare.meta).toEqual({});

    const withMeta = exportSave([], { playerA: '小明', playerB: '小红', note: '测试局' });
    expect(withMeta.meta.playerA).toBe('小明');
    expect(withMeta.meta.note).toBe('测试局');
  });

  it('导出的是副本，之后改动原数组不影响存档', () => {
    const actions = playRealGame();
    const save = exportSave(actions);
    const before = save.actions.length;
    actions.push({ type: 'drop', board: 3, cell: 1 });
    expect(save.actions.length).toBe(before);
  });
});

describe('存档导入与复算', () => {
  it('导出的存档能被完整复算，且终局一致', () => {
    const actions = playRealGame();
    const save = exportSave(actions);
    const result = importSave(save);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // 与直接用内核重放的结果比对
    const direct = replay(createInitialState(), actions);
    expect(result.record.final.cells).toEqual(direct.final.cells);
    expect(result.record.final.owners).toEqual(direct.final.owners);
    expect(result.record.final.turn).toBe(direct.final.turn);
    expect(result.record.final.moveCount).toBe(direct.final.moveCount);
    expect(result.record.actions.length).toBe(actions.length);
  });

  it('空存档合法（复算出初始状态）', () => {
    const result = importSave(exportSave([]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.final.moveCount).toBe(0);
    expect(result.record.final.status).toBe('playing');
  });

  it('JSON 字符串往返后仍能复算', () => {
    const json = stringifySave(exportSave(playRealGame(), { playerA: 'A' }));
    const result = parseSave(json);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.save.meta.playerA).toBe('A');
  });

  it('导出的 JSON 是纯文本（无 Buffer / 类实例）', () => {
    const json = stringifySave(exportSave(playRealGame()));
    expect(typeof json).toBe('string');
    // 能被标准 JSON.parse 解析
    expect(() => JSON.parse(json)).not.toThrow();
  });
});

describe('坏存档必须被拒绝', () => {
  it('非对象被拒', () => {
    expect(importSave(null).ok).toBe(false);
    expect(importSave('string').ok).toBe(false);
    expect(importSave(42).ok).toBe(false);
  });

  it('缺少 version 被拒', () => {
    const r = importSave({ actions: [] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('version');
  });

  it('版本过高被拒（避免静默错算）', () => {
    const r = importSave({ version: 999, actions: [] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('999');
  });

  it('缺少 actions 被拒', () => {
    const r = importSave({ version: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('actions');
  });

  it('含非法动作的存档被拒，且原因提到重放失败', () => {
    // 首手落中心格，违反 R3.3
    const r = importSave({
      version: 1,
      rulesVersion: '1.0',
      meta: {},
      actions: [{ type: 'drop', board: 5, cell: 5 }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('重放');
  });

  it('动作顺序被打乱的存档被拒', () => {
    const actions = playRealGame();
    // 交换前两步：第二步落在宫 1 格 2，但此时应强制进宫 1 —— 仍然合法；
    // 改为把最后一步提前，破坏强制路由
    if (actions.length >= 3) {
      const scrambled: Action[] = [actions[2]!, actions[0]!, actions[1]!];
      const r = importSave({ version: 1, rulesVersion: '1.0', meta: {}, actions: scrambled });
      // 要么被拒，要么复算出的终局与原始不同 —— 两者都说明没有静默通过
      if (r.ok) {
        const orig = replay(createInitialState(), actions).final;
        expect(r.record.final.cells).not.toEqual(orig.cells);
      } else {
        expect(r.reason.length).toBeGreaterThan(0);
      }
    }
  });

  it('JSON 语法错误被拒并说明', () => {
    const r = parseSave('{not json');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('JSON');
  });

  it('actions 不是数组被拒', () => {
    const r = importSave({ version: 1, actions: 'nope' });
    expect(r.ok).toBe(false);
  });
});

describe('存档往返（模糊：多局）', () => {
  it('连续导出导入 5 次，终局始终一致', () => {
    const actions = playRealGame();
    let current = exportSave(actions);
    let expected = replay(createInitialState(), actions).final;
    expected = { ...expected };

    for (let i = 0; i < 5; i++) {
      const json = stringifySave(current);
      const parsed = parseSave(json);
      expect(parsed.ok, `第 ${i + 1} 次往返失败`).toBe(true);
      if (!parsed.ok) return;
      current = parsed.save;

      const final = parsed.record.final;
      expect(final.cells).toEqual(expected.cells);
      expect(final.owners).toEqual(expected.owners);
      expect(final.status).toBe(expected.status);
    }
  });
});
