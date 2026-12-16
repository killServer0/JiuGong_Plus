import { describe, expect, it } from 'vitest';
import {
  chooseSide,
  createFlow,
  handBeats,
  onLeave,
  onSeatChange,
  setReady,
  startGame,
  submitHand,
  toStage,
} from '../src/flow.js';

/**
 * 九宫 Plus · 房间流程测试
 *
 * 守的是 YGOMobile 那套房间规则：
 *   - 房主 = 最先进入的人（可以是观战者）
 *   - 两位棋手都准备，房主才能开始
 *   - 开始后猜拳，赢家选先后手
 */

describe('石头剪刀布判定', () => {
  it('石头赢剪刀', () => {
    expect(handBeats('rock', 'scissors')).toBe(true);
    expect(handBeats('scissors', 'rock')).toBe(false);
  });

  it('剪刀赢布', () => {
    expect(handBeats('scissors', 'paper')).toBe(true);
    expect(handBeats('paper', 'scissors')).toBe(false);
  });

  it('布赢石头', () => {
    expect(handBeats('paper', 'rock')).toBe(true);
    expect(handBeats('rock', 'paper')).toBe(false);
  });

  it('同手势不赢', () => {
    for (const h of ['rock', 'scissors', 'paper'] as const) {
      expect(handBeats(h, h)).toBe(false);
    }
  });
});

describe('准备状态', () => {
  it('棋手可以准备与取消', () => {
    const f = createFlow('p1');

    expect(setReady(f, 1, true).ok).toBe(true);
    expect(f.seat1Ready).toBe(true);

    expect(setReady(f, 1, false).ok).toBe(true);
    expect(f.seat1Ready).toBe(false);
  });

  it('观战者（无座位）不能准备', () => {
    const f = createFlow('p1');
    const r = setReady(f, null, true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('观战者');
  });

  it('对局开始后不能再改准备', () => {
    const f = createFlow('p1');
    f.phase = 'playing';
    const r = setReady(f, 1, true);
    expect(r.ok).toBe(false);
  });
});

describe('房主开始游戏', () => {
  it('两人都准备 + 房主请求 → 进入猜拳', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);

    const r = startGame(f, 'p1', true);
    expect(r.ok).toBe(true);
    expect(f.phase).toBe('rps');
  });

  it('非房主不能开始', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);

    const r = startGame(f, 'p2', true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('房主');
  });

  it('有人没准备不能开始', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    // 2 号没准备

    const r = startGame(f, 'p1', true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('准备');
  });

  it('只有一个棋手不能开始', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);

    const r = startGame(f, 'p1', false); // hasTwoPlayers = false
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('两位棋手');
  });

  it('在自己的房间里，观战者当房主也能开始', () => {
    /*
     * 这是 YGOMobile 的关键规则：谁先开的房谁说了算。
     * 房主身份与「是否上桌」无关。
     */
    const f = createFlow('host-is-spectator');
    setReady(f, 1, true);
    setReady(f, 2, true);

    const r = startGame(f, 'host-is-spectator', true);
    expect(r.ok).toBe(true);
    expect(f.phase).toBe('rps');
  });
});

describe('猜拳', () => {
  const toRps = (): ReturnType<typeof createFlow> => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);
    startGame(f, 'p1', true);
    return f;
  };

  it('一方出拳时不判定，等另一方', () => {
    const f = toRps();
    submitHand(f, 1, 'rock');

    expect(f.seat1Hand).toBe('rock');
    expect(f.rpsWinner).toBeNull();
  });

  it('双方出拳后分出胜负', () => {
    const f = toRps();
    submitHand(f, 1, 'rock');
    submitHand(f, 2, 'scissors');

    expect(f.rpsWinner).toBe(1);
    expect(f.rpsDraw).toBe(false);
  });

  it('平局后清空重来', () => {
    const f = toRps();
    submitHand(f, 1, 'rock');
    submitHand(f, 2, 'rock');

    expect(f.rpsDraw).toBe(true);
    expect(f.rpsWinner).toBeNull();
    // 清空了，可以重出
    expect(f.seat1Hand).toBeNull();
    expect(f.seat2Hand).toBeNull();
  });

  it('观战者不能出拳', () => {
    const f = toRps();
    const r = submitHand(f, null, 'rock');
    expect(r.ok).toBe(false);
  });

  it('非猜拳阶段不能出拳', () => {
    const f = createFlow('p1'); // waiting
    const r = submitHand(f, 1, 'rock');
    expect(r.ok).toBe(false);
  });
});

describe('选先后手', () => {
  const toWinner = (): ReturnType<typeof createFlow> => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);
    startGame(f, 'p1', true);
    submitHand(f, 1, 'rock');
    submitHand(f, 2, 'scissors'); // 1 赢
    return f;
  };

  it('赢家选先手', () => {
    const f = toWinner();
    const r = chooseSide(f, 1, 'first');

    expect(r.ok).toBe(true);
    expect(f.firstPlayer).toBe(1);
    expect(f.phase).toBe('playing');
  });

  it('赢家选后手', () => {
    const f = toWinner();
    const r = chooseSide(f, 1, 'second');

    expect(r.ok).toBe(true);
    expect(f.firstPlayer).toBe(2); // 对手先手
    expect(f.phase).toBe('playing');
  });

  it('输家不能选', () => {
    const f = toWinner();
    const r = chooseSide(f, 2, 'first');

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('赢家');
  });

  it('还没分出胜负不能选', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);
    startGame(f, 'p1', true);
    submitHand(f, 1, 'rock'); // 只有一方出

    const r = chooseSide(f, 1, 'first');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('分出胜负');
  });
});

describe('成员变动', () => {
  it('房主离开后顺延', () => {
    const f = createFlow('p1');
    onLeave(f, 'p1', null, ['p2', 'p3']);

    expect(f.hostId).toBe('p2');
  });

  it('最后一人离开后房主为空', () => {
    const f = createFlow('p1');
    onLeave(f, 'p1', null, []);

    expect(f.hostId).toBeNull();
  });

  it('棋手在对局中离开 → 退回等待', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);
    startGame(f, 'p1', true);
    submitHand(f, 1, 'rock');
    submitHand(f, 2, 'scissors');
    chooseSide(f, 1, 'first');

    expect(f.phase).toBe('playing');

    onLeave(f, 'p2', 2, ['p1']);

    expect(f.phase, '棋手走了，对局作废').toBe('waiting');
    expect(f.seat1Ready).toBe(false);
    expect(f.seat2Ready).toBe(false);
    expect(f.firstPlayer).toBeNull();
  });

  it('观战者离开不影响阶段', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);
    startGame(f, 'p1', true);

    onLeave(f, 'spectator-1', null, ['p1', 'p2']);

    expect(f.phase, '观战者走不影响').toBe('rps');
  });

  it('换人上桌会清准备与猜拳', () => {
    const f = createFlow('p1');
    setReady(f, 1, true);
    setReady(f, 2, true);
    startGame(f, 'p1', true);

    onSeatChange(f, 2);

    expect(f.phase).toBe('waiting');
    expect(f.seat2Ready).toBe(false);
    expect(f.seat1Ready).toBe(false);
  });
});

describe('快照', () => {
  it('toStage 反映当前状态', () => {
    const f = createFlow('host');
    setReady(f, 1, true);

    const s = toStage(f);
    expect(s.phase).toBe('waiting');
    expect(s.hostId).toBe('host');
    expect(s.seat1Ready).toBe(true);
    expect(s.seat2Ready).toBe(false);
    expect(s.rps.winner).toBeNull();
    expect(s.firstPlayer).toBeNull();
  });
});
