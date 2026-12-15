/**
 * 九宫 Plus · 规则内核 —— 回放帧测试
 *
 * 回放器是「拿存档逐步看」的功能，最容易出的问题是**帧与动作错位**：
 * 第 N 帧应该等于「走了前 N 步」的局面。这里把它作为核心断言。
 */

import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createInitialState,
  replay,
  replayFrames,
  replayToStep,
  replayToFinal,
} from '../src/index.js';
import type { Action } from '../src/index.js';

const MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

describe('replayFrames 基本结构', () => {
  it('帧数 = 动作数 + 1（含开局帧）', () => {
    expect(replayFrames(MOVES).length).toBe(MOVES.length + 1);
    expect(replayFrames([]).length).toBe(1);
  });

  it('第 0 帧是开局：无动作、无事件、格子全空', () => {
    const f = replayFrames(MOVES)[0]!;
    expect(f.index).toBe(0);
    expect(f.action).toBeNull();
    expect(f.events).toEqual([]);
    expect(f.label).toBe('开局');
    expect(f.state.moveCount).toBe(0);
    expect(f.state.cells.every((v) => v === 0)).toBe(true);
  });

  it('每一步的 index 连续递增', () => {
    const frames = replayFrames(MOVES);
    frames.forEach((f, i) => expect(f.index).toBe(i));
  });

  it('每帧都带该步动作与摘要文本', () => {
    const frames = replayFrames(MOVES);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]!.action).toEqual(MOVES[i - 1]);
      expect(frames[i]!.label.length).toBeGreaterThan(0);
      expect(frames[i]!.label).not.toBe('开局');
    }
  });

  it('首帧之外每帧都有事件（至少一条 move）', () => {
    const frames = replayFrames(MOVES);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]!.events.length).toBeGreaterThan(0);
    }
  });
});

describe('帧与动作严格对应', () => {
  it('第 N 帧 = 走前 N 步的局面', () => {
    const frames = replayFrames(MOVES);
    for (let n = 0; n <= MOVES.length; n++) {
      const expected = replayToFinal(createInitialState(), MOVES.slice(0, n));
      expect(frames[n]!.state.cells, `第 ${n} 帧格子不符`).toEqual(expected.cells);
      expect(frames[n]!.state.owners).toEqual(expected.owners);
      expect(frames[n]!.state.turn).toBe(expected.turn);
      expect(frames[n]!.state.forced).toBe(expected.forced);
      expect(frames[n]!.state.chooser).toBe(expected.chooser);
      expect(frames[n]!.state.moveCount).toBe(expected.moveCount);
    }
  });

  it('最后一帧等于终局（与 replay 一致）', () => {
    const frames = replayFrames(MOVES);
    const record = replay(createInitialState(), MOVES);
    const last = frames[frames.length - 1]!;
    expect(last.state.cells).toEqual(record.final.cells);
    expect(last.state.status).toBe(record.final.status);
  });

  it('逐帧 applyAction 与帧内状态一致（帧不是凭空造的）', () => {
    const frames = replayFrames(MOVES);
    let state = createInitialState();
    for (let i = 1; i < frames.length; i++) {
      state = applyAction(state, MOVES[i - 1]!).state;
      expect(frames[i]!.state.cells).toEqual(state.cells);
    }
  });

  it('事件总量与 replay 的汇总一致', () => {
    const frames = replayFrames(MOVES);
    const totalFromFrames = frames.reduce((n, f) => n + f.events.length, 0);
    const record = replay(createInitialState(), MOVES);
    expect(totalFromFrames).toBe(record.events.length);
  });
});

describe('replayToStep 边界处理', () => {
  it('合法步数返回对应帧', () => {
    expect(replayToStep(MOVES, 0).index).toBe(0);
    expect(replayToStep(MOVES, 2).index).toBe(2);
    expect(replayToStep(MOVES, 3).index).toBe(3);
  });

  it('超过末尾时夹到最后一帧（不抛异常）', () => {
    expect(replayToStep(MOVES, 999).index).toBe(3);
  });

  it('负数夹到开局', () => {
    expect(replayToStep(MOVES, -5).index).toBe(0);
  });

  it('小数向下取整', () => {
    expect(replayToStep(MOVES, 1.9).index).toBe(1);
  });

  it('NaN 当作 0', () => {
    expect(replayToStep(MOVES, Number.NaN).index).toBe(0);
  });

  it('空动作序列永远返回开局帧', () => {
    expect(replayToStep([], 0).index).toBe(0);
    expect(replayToStep([], 10).index).toBe(0);
  });
});

describe('回放与悔棋的一致性', () => {
  it('悔棋后剩余动作的回放帧数正确', () => {
    const undone = MOVES.slice(0, 2);
    const frames = replayFrames(undone);
    expect(frames.length).toBe(3);
    expect(frames[frames.length - 1]!.state.moveCount).toBe(2);
  });
});

describe('纯函数性', () => {
  it('replayFrames 不修改传入的动作数组', () => {
    const original = [...MOVES];
    replayFrames(original);
    expect(original.length).toBe(MOVES.length);
  });

  it('多次调用结果一致（确定性）', () => {
    const a = replayFrames(MOVES);
    const b = replayFrames(MOVES);
    expect(a.map((f) => f.state.cells)).toEqual(b.map((f) => f.state.cells));
  });
});
