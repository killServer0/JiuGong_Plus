/**
 * 九宫 Plus · 观战者「让出座位」的边界情况
 *
 * 这个场景来自实测 bug：界面上「切到联机模式」和「勾选观战」是两个独立动作，
 * 前者会先用普通身份连一次（占座），后者再以观战者身份重连。
 *
 * 如果 joinAsSpectator 发现「这个人已在座位上」就直接 return，
 * 第一次占的座位会一直留着 —— 观战者反而成了玩家。
 */

import { describe, expect, it } from 'vitest';
import { createInitialState } from '@jiugong/rules-core';
import {
  createRoom,
  isSpectator,
  joinAsSpectator,
  joinRoom,
  leaveSpectator,
  roomSummary,
  seatOf,
  spectatorIds,
  submitAction,
} from '../src/room.js';

describe('观战者基础', () => {
  it('观战不占座位', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'spec', '观众');

    expect(room.seat1).toBeNull();
    expect(room.seat2).toBeNull();
    expect(roomSummary(room).spectatorCount).toBe(1);
  });

  it('座位满了观战者仍能进', () => {
    const room = createRoom('r');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2');
    // 第三个玩家会抛错
    expect(() => joinRoom(room, 'p3')).toThrow();

    // 观战者可以进
    joinAsSpectator(room, 'p3');
    expect(roomSummary(room).spectatorCount).toBe(1);
  });

  it('重复加入观战只留一条（幂等）', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'spec');
    joinAsSpectator(room, 'spec');
    joinAsSpectator(room, 'spec');
    expect(roomSummary(room).spectatorCount).toBe(1);
  });

  it('spectatorIds 返回全部观战者', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'a');
    joinAsSpectator(room, 'b');
    expect(spectatorIds(room).sort()).toEqual(['a', 'b']);
  });

  it('isSpectator 判定正确', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'spec');
    expect(isSpectator(room, 'spec')).toBe(true);
    expect(isSpectator(room, 'nobody')).toBe(false);
  });

  it('观战者离开后从名册移除', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'spec');
    leaveSpectator(room, 'spec');
    expect(roomSummary(room).spectatorCount).toBe(0);
  });
});

describe('观战者让出已有座位（实测 bug 的回归）', () => {
  it('已在 seat1 的人改当观战者 → 让出座位', () => {
    const room = createRoom('r');
    // 先用普通身份占座（模拟「先切联机模式」）
    expect(joinRoom(room, 'me', '我')).toBe(1);
    expect(seatOf(room, 'me')).toBe(1);

    // 再以观战者身份加入（模拟「勾选观战」）
    joinAsSpectator(room, 'me', '我');

    expect(seatOf(room, 'me'), '必须让出座位').toBeNull();
    expect(room.seat1, 'seat1 应空出来').toBeNull();
    expect(isSpectator(room, 'me')).toBe(true);
    expect(roomSummary(room).spectatorCount).toBe(1);
  });

  it('已在 seat2 的人改当观战者 → 让出座位', () => {
    const room = createRoom('r');
    joinRoom(room, 'p1');
    joinRoom(room, 'p2', '');
    expect(seatOf(room, 'p2')).toBe(2);

    joinAsSpectator(room, 'p2');

    expect(seatOf(room, 'p2')).toBeNull();
    expect(room.seat2).toBeNull();
    expect(isSpectator(room, 'p2')).toBe(true);
  });

  it('让出座位后别人可以补位', () => {
    const room = createRoom('r');
    joinRoom(room, 'me');
    expect(seatOf(room, 'me')).toBe(1);

    // 改当观战者
    joinAsSpectator(room, 'me');

    // 另一个人应当能坐进 seat1
    expect(joinRoom(room, 'other')).toBe(1);
    expect(roomSummary(room).seat1).toBe('other');
    expect(roomSummary(room).spectatorCount).toBe(1);
  });
});

describe('观战者不能提交动作', () => {
  it('观战者的动作被拒绝，且原因区分于「不在房间」', () => {
    const room = createRoom('r');
    joinRoom(room, 'p1');
    joinAsSpectator(room, 'spec');

    room.state = { ...createInitialState(), firstMoveDone: true };

    const r = submitAction(room, 'spec', { type: 'drop', board: 1, cell: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('观战');
      expect(r.reason).not.toContain('不在');
    }
  });

  it('根本不在房间的人，原因不同', () => {
    const room = createRoom('r');
    joinRoom(room, 'p1');

    const r = submitAction(room, 'stranger', { type: 'drop', board: 1, cell: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('不在');
  });

  it('观战者不能提交，但玩家可以（对照）', () => {
    const room = createRoom('r');
    joinRoom(room, 'p1');
    joinAsSpectator(room, 'spec');

    room.state = { ...createInitialState(), firstMoveDone: true };

    const byPlayer = submitAction(room, 'p1', { type: 'drop', board: 1, cell: 1 });
    expect(byPlayer.ok).toBe(true);

    const bySpec = submitAction(room, 'spec', { type: 'drop', board: 1, cell: 2 });
    expect(bySpec.ok).toBe(false);
  });
});
