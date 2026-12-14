/**
 * 九宫 Plus · 服务器房间逻辑测试
 *
 * 重点覆盖**本作特有的坑**：
 *   决策方不一定是行棋方 —— 死宫重定向时由占领者指定（R5.1），
 *   服务器必须按「决策方」而非「turn」来校验，否则会错杀合法动作、
 *   或放过非法动作。
 */

import { describe, expect, it } from 'vitest';
import { applyAction, createInitialState } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
import {
  actionsSince,
  createRoom,
  joinRoom,
  seatOf,
  submitAction,
} from '../src/room.js';

describe('房间与座位', () => {
  it('两个玩家依次入座 1、2 号位', () => {
    const room = createRoom('r1');
    expect(joinRoom(room, 'p1')).toBe(1);
    expect(joinRoom(room, 'p2')).toBe(2);
    expect(seatOf(room, 'p1')).toBe(1);
    expect(seatOf(room, 'p2')).toBe(2);
    expect(seatOf(room, 'p3')).toBeNull();
  });

  it('同一玩家重复入座返回原座位', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    expect(joinRoom(room, 'p1')).toBe(1);
  });

  it('房间满了不能再加入', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');
    expect(() => joinRoom(room, 'p3')).toThrow();
  });
});

describe('动作提交', () => {
  it('非房间内玩家被拒', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    const r = submitAction(room, 'stranger', { type: 'drop', board: 1, cell: 1 });
    expect(r.ok).toBe(false);
  });

  it('首手合法动作被接受', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    const r = submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.action.seq).toBe(0);
      expect(r.action.by).toBe(1);
    }
  });

  it('首手落中心格被拒（内核规则 R3.3）', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    const r = submitAction(room, 'p1', { type: 'drop', board: 5, cell: 5 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('中心');
  });

  it('不是自己回合的动作被拒', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');
    submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    // 现在轮到 p2
    const r = submitAction(room, 'p1', { type: 'drop', board: 1, cell: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('决策回合');
  });

  it('违反强制路由的动作被拒', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');
    submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    // p1 落格 1 → p2 必须进宫 1
    const r = submitAction(room, 'p2', { type: 'drop', board: 5, cell: 1 });
    expect(r.ok).toBe(false);
  });

  it('动作流序号连续递增', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');
    submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    submitAction(room, 'p2', { type: 'drop', board: 1, cell: 2 });
    submitAction(room, 'p1', { type: 'drop', board: 2, cell: 1 });
    expect(room.actions.map((a) => a.seq)).toEqual([0, 1, 2]);
    expect(room.nextSeq).toBe(3);
  });

  it('actionsSince 能取出增量', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');
    submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    submitAction(room, 'p2', { type: 'drop', board: 1, cell: 2 });
    submitAction(room, 'p1', { type: 'drop', board: 2, cell: 1 });

    expect(actionsSince(room, 0).length).toBe(3);
    expect(actionsSince(room, 2).length).toBe(1);
    expect(actionsSince(room, 99).length).toBe(0);
  });
});

describe('死宫重定向时的决策方校验（本作特有）', () => {
  /**
   * 构造：A 占宫 7，B 落格 7 → 目标宫 7 已被 A 占领 →
   * 下一手的**决策方是 A**（不是行棋方 B）。
   *
   * 于是：
   *   - A 可以提交「指定」动作（R5.1）
   *   - B 此时不能提交任何动作（决策权不在他手上）
   */
  function roomWithDeadBoard(): ReturnType<typeof createRoom> {
    const room = createRoom('r1');
    joinRoom(room, 'p1'); // 座位 1 = A
    joinRoom(room, 'p2'); // 座位 2 = B

    // 直接把状态摆成「A 占宫 7，B 刚落格 7」
    const state = createInitialState();
    const owners = state.owners.slice();
    owners[6] = 1; // 宫 7 归 A
    const cells = state.cells.slice();
    cells[(1 - 1) * 9 + (7 - 1)] = 2; // 宫 1 格 7 是 B 的子

    room.state = {
      ...state,
      owners,
      cells,
      turn: 2, // **行棋方**是 B —— 指定完宫后由 B 落子
      forced: 0,
      chooser: 1, // **决策方**是 A —— 因为宫 7 被 A 占，由 A 指定
      firstMoveDone: true,
    };
    room.nextSeq = 0;
    room.actions.length = 0;
    return room;
  }

  it('决策权在对手手上时，行棋方不能自己提交动作', () => {
    const room = roomWithDeadBoard();
    // 座位 1 = A（决策方，要指定宫）；座位 2 = B（行棋方，但决策权不在他手上）
    // B 不能抢着落子 —— 必须先由 A 指定宫
    const r = submitAction(room, 'p2', { type: 'drop', board: 3, cell: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('决策回合');
  });

  it('决策方可以提交指定动作', () => {
    const room = roomWithDeadBoard();
    const action: Action = { type: 'designate', player: 1, board: 3 };
    const r = submitAction(room, 'p1', action);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(room.state.forced).toBe(3);
      expect(room.state.chooser).toBe(0);
    }
  });

  it('指定后由行棋方落子，决策方随之切换', () => {
    const room = roomWithDeadBoard();
    submitAction(room, 'p1', { type: 'designate', player: 1, board: 3 });
    // 现在 B 可以落子了
    const r = submitAction(room, 'p2', { type: 'drop', board: 3, cell: 1 });
    expect(r.ok).toBe(true);
  });
});

describe('房间状态与动作流一致', () => {
  it('权威状态可由动作流复算得到', () => {
    const room = createRoom('r1');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');

    submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    submitAction(room, 'p2', { type: 'drop', board: 1, cell: 2 });
    submitAction(room, 'p1', { type: 'drop', board: 2, cell: 1 });

    // 从初始状态复算动作流，应当与 room.state 一致
    let state = createInitialState();
    for (const rec of room.actions) {
      state = applyAction(state, rec.action).state;
    }

    expect(state.cells).toEqual(room.state.cells);
    expect(state.owners).toEqual(room.state.owners);
    expect(state.turn).toBe(room.state.turn);
    expect(state.status).toBe(room.state.status);
  });
});
