/**
 * 九宫 Plus · 协议测试
 */

import { describe, expect, it } from 'vitest';
import { applyAction, createInitialState } from '@jiugong/rules-core';
import type { Action, GameState, Player } from '@jiugong/rules-core';
import {
  decodeClient,
  decodeServer,
  encode,
  isClientMessage,
  isServerMessage,
  replayAndVerify,
  SPECTATOR_SEAT,
  type RecordedAction,
  statesEqual,
} from '../src/index.js';

describe('编解码', () => {
  it('客户端消息能往返', () => {
    const msg = {
      type: 'action' as const,
      roomId: 'r1',
      seq: 3,
      action: { type: 'drop' as const, board: 5 as const, cell: 1 as const },
    };
    expect(decodeClient(encode(msg))).toEqual(msg);
  });

  it('服务器消息能往返', () => {
    const msg = {
      type: 'state' as const,
      roomId: 'r1',
      actions: [],
      snapshot: createInitialState(),
    };
    expect(decodeServer(encode(msg))).toEqual(msg);
  });

  it('非法 JSON 抛错', () => {
    expect(() => decodeClient('{not json')).toThrow();
  });

  it('结构不对的消息被判为非法', () => {
    expect(isClientMessage({ type: 'action' })).toBe(false);
    expect(isClientMessage({ type: 'unknown' })).toBe(false);
    expect(isServerMessage({ type: 'welcome' })).toBe(false);
  });

  it('动作的宫号格号越界判为非法', () => {
    expect(
      isClientMessage({
        type: 'action',
        roomId: 'r',
        seq: 0,
        action: { type: 'drop', board: 10, cell: 1 },
      }),
    ).toBe(false);
    expect(
      isClientMessage({
        type: 'action',
        roomId: 'r',
        seq: 0,
        action: { type: 'drop', board: 1, cell: 0 },
      }),
    ).toBe(false);
  });
});

describe('复算校验', () => {
  /** 走几步产生一个真实状态 */
  function playSome(): { actions: RecordedAction[]; snapshot: GameState } {
    let state = createInitialState();
    const actions: RecordedAction[] = [];

    const steps = [
      { type: 'drop' as const, board: 1 as const, cell: 1 as const },
      { type: 'drop' as const, board: 1 as const, cell: 2 as const },
      { type: 'drop' as const, board: 2 as const, cell: 1 as const },
    ];
    for (const [i, action] of steps.entries()) {
      state = applyAction(state, action).state;
      actions.push({ seq: i, action, by: (i % 2 === 0 ? 1 : 2) as Player });
    }
    return { actions, snapshot: state };
  }

  it('动作流与快照一致 → 校验通过', () => {
    const { actions, snapshot } = playSome();
    const result = replayAndVerify(actions, snapshot);
    expect(result.matches).toBe(true);
    expect(result.divergedAt).toBe(-1);
    expect(statesEqual(result.state, snapshot)).toBe(true);
  });

  it('快照被篡改 → 校验失败', () => {
    const { actions, snapshot } = playSome();
    const tamperedCells = snapshot.cells.slice();
    tamperedCells[0] = 2; // 篡改第一格
    const tampered: GameState = { ...snapshot, cells: tamperedCells };

    const result = replayAndVerify(actions as never, tampered);
    expect(result.matches).toBe(false);
  });

  it('动作流被插入伪造动作 → 校验失败', () => {
    const { actions, snapshot } = playSome();
    const forged = [
      ...actions,
      {
        seq: 99,
        action: { type: 'drop', board: 9, cell: 9 } as Action,
        by: 1 as const,
      },
    ];
    const result = replayAndVerify(forged, snapshot);
    expect(result.matches).toBe(false);
  });

  it('非法动作导致分歧并给出序号', () => {
    const bad = [
      {
        seq: 0,
        action: { type: 'drop', board: 5, cell: 5 } as Action, // 首手禁中心格
        by: 1 as const,
      },
    ];
    const result = replayAndVerify(bad, createInitialState());
    expect(result.matches).toBe(false);
    expect(result.divergedAt).toBe(0);
  });

  it('空动作流与初始状态一致', () => {
    const result = replayAndVerify([], createInitialState());
    expect(result.matches).toBe(true);
  });
});

describe('状态比较', () => {
  it('相同状态相等', () => {
    expect(statesEqual(createInitialState(), createInitialState())).toBe(true);
  });

  it('格子不同则不等', () => {
    const a = createInitialState();
    const b = { ...a, cells: a.cells.slice() };
    b.cells[0] = 1;
    expect(statesEqual(a, b)).toBe(false);
  });

  it('归属不同则不等', () => {
    const a = createInitialState();
    const b = { ...a, owners: [1, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(statesEqual(a, b)).toBe(false);
  });

describe('观战者消息', () => {
  it('join 可带 spectator 标记', () => {
    const msg = {
      type: 'join' as const,
      roomId: 'r1',
      playerId: 'spec',
      spectator: true,
    };
    expect(isClientMessage(msg)).toBe(true);
    expect(decodeClient(encode(msg))).toEqual(msg);
  });

  it('spectator 可省略（普通玩家）', () => {
    const msg = { type: 'join' as const, roomId: 'r1', playerId: 'p1' };
    expect(isClientMessage(msg)).toBe(true);
    expect(decodeClient(encode(msg))).toEqual(msg);
  });

  it('spectator 不是布尔时判为非法', () => {
    expect(
      isClientMessage({ type: 'join', roomId: 'r1', playerId: 'p1', spectator: 'yes' }),
    ).toBe(false);
    expect(
      isClientMessage({ type: 'join', roomId: 'r1', playerId: 'p1', spectator: 1 }),
    ).toBe(false);
  });

  it('spectator 为 false 也合法', () => {
    const msg = { type: 'join' as const, roomId: 'r1', playerId: 'p1', spectator: false };
    expect(isClientMessage(msg)).toBe(true);
  });

  it('SPECTATOR_SEAT 是 0（与 Player 的 1|2 区分开）', () => {
    expect(SPECTATOR_SEAT).toBe(0);
  });

  it('welcome 可携带 spectators 列表', () => {
    const msg = {
      type: 'welcome' as const,
      protocolVersion: 1,
      room: {
        roomId: 'r1',
        seat1: 'p1',
        seat2: null,
        yourSeat: SPECTATOR_SEAT as 0,
        spectators: ['spec1', 'spec2'],
      },
      actions: [],
      snapshot: createInitialState(),
    };
    expect(isServerMessage(msg)).toBe(true);
    expect(decodeServer(encode(msg))).toEqual(msg);
  });
});
});
