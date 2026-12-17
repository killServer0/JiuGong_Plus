import { describe, expect, it } from 'vitest';
import {
  applyAction,
  centerHandicap,
  createInitialState,
  decider,
} from '../src/index.js';
import type { BoardIndex, CellIndex, Player } from '../src/index.js';

/**
 * 开局预置（让子）测试
 *
 * 守的是「让子 ≠ 走一步」这条区分：
 *
 *   - 预置的棋子出现在盘上
 *   - 但 turn、moveCount、firstMoveDone **都不变**
 *   - 因此它不会让 AI 白得先手，与「猜拳定先后」不冲突
 */

const CENTER_BOARD = 5 as BoardIndex;
const CENTER_CELL = 5 as CellIndex;

/** 取某宫某格的棋子归属 */
function cellAt(
  state: ReturnType<typeof createInitialState>,
  board: number,
  cell: number,
): number {
  return state.cells[(board - 1) * 9 + (cell - 1)]!;
}

describe('标准开局', () => {
  it('不传 setup 时是空盘', () => {
    const s = createInitialState();
    expect(s.cells.every((c) => c === 0)).toBe(true);
    expect(s.owners.every((o) => o === 0)).toBe(true);
  });

  it('标准开局 turn=1 moveCount=0', () => {
    const s = createInitialState();
    expect(s.turn).toBe(1);
    expect(s.moveCount).toBe(0);
    expect(s.firstMoveDone).toBe(false);
  });
});

describe('中心格让子', () => {
  it('AI 占中心宫中心格', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    expect(cellAt(s, 5, 5), '中心宫中心格应是 AI(2)').toBe(2);
  });

  it('让子**不算一步**：moveCount 仍是 0', () => {
    /*
     * 这是最关键的一条。
     *
     * 若让子算作一步，AI 就白得了一手先手 ——
     * 而需求是「AI 天生占有该格，之后照常猜拳定先后」。
     */
    const s = createInitialState(undefined, centerHandicap(2));
    expect(s.moveCount, '让子不该计入步数').toBe(0);
  });

  it('让子不改变 turn', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    expect(s.turn, '仍该轮到先手方（1）').toBe(1);
  });

  it('让子不改变 firstMoveDone', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    expect(s.firstMoveDone, '首手标记不该被让子置位').toBe(false);
  });

  it('让子不改变状态（仍是进行中）', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    expect(s.status).toBe('playing');
    expect(s.winner).toBeNull();
  });

  it('让子不占宫（单格连不成线）', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    expect(s.owners[4], '中心宫不该被判给 AI').toBe(0);
  });

  it('其余格子仍是空的', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    const filled = s.cells.filter((c) => c !== 0);
    expect(filled.length, '只有一颗让子').toBe(1);
  });

  it('A 方也能被让子', () => {
    const s = createInitialState(undefined, centerHandicap(1));
    expect(cellAt(s, 5, 5)).toBe(1);
  });
});

describe('让子后的正常对局', () => {
  it('让子格不可再落子', () => {
    /*
     * 中心格已被占，落子应被拒（或状态里该格仍属 AI）。
     * 用 applyAction 直接试，看是否抛错。
     */
    let s = createInitialState(undefined, centerHandicap(2));
    expect(() => {
      s = applyAction(s, { type: 'drop', board: CENTER_BOARD, cell: CENTER_CELL }).state;
    }).toThrow();
  });

  it('其他格照常可落', () => {
    let s = createInitialState(undefined, centerHandicap(2));
    const r = applyAction(s, { type: 'drop', board: 1, cell: 1 });
    s = r.state;
    expect(s.moveCount).toBe(1);
    expect(cellAt(s, 1, 1)).toBe(1);
  });

  it('让子局的决策方仍是 turn 那一方', () => {
    const s = createInitialState(undefined, centerHandicap(2));
    // 让子没改变 turn，所以决策方是 1
    expect(decider(s)).toBe(1);
  });
});

describe('多格让子', () => {
  it('同宫连成线时该宫直接判给让子方', () => {
    /*
     * 单格让子不会触发，但结构上要支持多格。
     * 宫 5 的格 4/5/6 是中间一行，连起来就该判给 AI。
     */
    const s = createInitialState(undefined, {
      presets: [
        { board: 5 as BoardIndex, cell: 4 as CellIndex, owner: 2 as Player },
        { board: 5 as BoardIndex, cell: 5 as CellIndex, owner: 2 as Player },
        { board: 5 as BoardIndex, cell: 6 as CellIndex, owner: 2 as Player },
      ],
    });
    expect(s.owners[4], '宫 5 应判给 AI').toBe(2);
  });
});

describe('确定性', () => {
  it('同样的 setup 产出同样的状态', () => {
    const a = createInitialState(12345, centerHandicap(2));
    const b = createInitialState(12345, centerHandicap(2));
    expect(a.cells).toEqual(b.cells);
    expect(a.owners).toEqual(b.owners);
  });

  it('rngState 不受 setup 影响', () => {
    const s = createInitialState(42, centerHandicap(2));
    expect(s.rngState).toBe(42);
  });
});
