/**
 * 九宫 Plus · 归档查询（筛选 / 排序 / 分页）—— 纯函数单测
 *
 * 这些函数不碰网络与磁盘，密集测边界。
 */

import { describe, expect, it } from 'vitest';
import {
  matchesFilter,
  parseFilter,
  parseSort,
  queryArchives,
  sortArchives,
  type ArchiveFilter,
} from '../src/query.js';
import type { ArchiveSummary } from '../src/store.js';

/** 构造摘要 */
function item(over: Partial<ArchiveSummary> = {}): ArchiveSummary {
  return {
    roomId: 'r',
    seat1: '甲',
    seat2: '乙',
    moveCount: 10,
    status: 'won',
    winner: 1,
    playedAt: '2024-01-01T00:00:00Z',
    ...over,
  };
}

const EMPTY: ArchiveFilter = {};

describe('matchesFilter — 玩家名', () => {
  it('命中座位 1', () => {
    expect(matchesFilter(item({ seat1: '小明' }), { player: '小明' })).toBe(true);
  });

  it('命中座位 2', () => {
    expect(matchesFilter(item({ seat2: '小红' }), { player: '小红' })).toBe(true);
  });

  it('大小写不敏感', () => {
    expect(matchesFilter(item({ seat1: 'Alice' }), { player: 'alice' })).toBe(true);
  });

  it('部分匹配', () => {
    expect(matchesFilter(item({ seat1: '张三丰' }), { player: '三' })).toBe(true);
  });

  it('都不命中则排除', () => {
    expect(matchesFilter(item({ seat1: '甲', seat2: '乙' }), { player: '丙' })).toBe(false);
  });

  it('座位为 null 时不崩', () => {
    expect(matchesFilter(item({ seat1: null, seat2: null }), { player: '甲' })).toBe(false);
  });
});

describe('matchesFilter — 结果类型', () => {
  it('win 只留有胜者的', () => {
    expect(matchesFilter(item({ winner: 1 }), { result: 'win' })).toBe(true);
    expect(matchesFilter(item({ winner: null, status: 'draw' }), { result: 'win' })).toBe(false);
  });

  it('draw 只留和棋', () => {
    expect(matchesFilter(item({ status: 'draw', winner: null }), { result: 'draw' })).toBe(true);
    expect(matchesFilter(item({ status: 'won', winner: 1 }), { result: 'draw' })).toBe(false);
  });

  it('unfinished 只留未完', () => {
    expect(matchesFilter(item({ status: 'playing', winner: null }), { result: 'unfinished' })).toBe(
      true,
    );
    expect(matchesFilter(item({ status: 'won', winner: 1 }), { result: 'unfinished' })).toBe(false);
  });
});

describe('matchesFilter — 时间范围', () => {
  it('from 边界含等号', () => {
    const i = item({ playedAt: '2024-06-01T00:00:00Z' });
    expect(matchesFilter(i, { from: '2024-06-01T00:00:00Z' })).toBe(true);
    expect(matchesFilter(i, { from: '2024-06-02T00:00:00Z' })).toBe(false);
  });

  it('to 边界含等号', () => {
    const i = item({ playedAt: '2024-06-01T00:00:00Z' });
    expect(matchesFilter(i, { to: '2024-06-01T00:00:00Z' })).toBe(true);
    expect(matchesFilter(i, { to: '2024-05-31T00:00:00Z' })).toBe(false);
  });

  it('from 与 to 同时生效', () => {
    const i = item({ playedAt: '2024-06-15T00:00:00Z' });
    expect(matchesFilter(i, { from: '2024-06-01T00:00:00Z', to: '2024-06-30T00:00:00Z' })).toBe(true);
    expect(matchesFilter(i, { from: '2024-06-20T00:00:00Z', to: '2024-06-30T00:00:00Z' })).toBe(false);
  });

  it('非法时间被忽略而不是全排除', () => {
    expect(matchesFilter(item(), { from: 'not-a-date' })).toBe(true);
  });
});

describe('matchesFilter — 步数范围', () => {
  it('minMoves', () => {
    expect(matchesFilter(item({ moveCount: 10 }), { minMoves: 10 })).toBe(true);
    expect(matchesFilter(item({ moveCount: 9 }), { minMoves: 10 })).toBe(false);
  });

  it('maxMoves', () => {
    expect(matchesFilter(item({ moveCount: 10 }), { maxMoves: 10 })).toBe(true);
    expect(matchesFilter(item({ moveCount: 11 }), { maxMoves: 10 })).toBe(false);
  });

  it('区间', () => {
    const f = { minMoves: 5, maxMoves: 15 };
    expect(matchesFilter(item({ moveCount: 5 }), f)).toBe(true);
    expect(matchesFilter(item({ moveCount: 15 }), f)).toBe(true);
    expect(matchesFilter(item({ moveCount: 4 }), f)).toBe(false);
    expect(matchesFilter(item({ moveCount: 16 }), f)).toBe(false);
  });
});

describe('matchesFilter — 组合条件', () => {
  it('多个条件同时满足才通过', () => {
    const i = item({ seat1: '小明', status: 'won', winner: 1, moveCount: 20 });
    const f = { player: '小明', result: 'win' as const, minMoves: 15 };
    expect(matchesFilter(i, f)).toBe(true);

    // 只改一项就该失败
    expect(matchesFilter({ ...i, moveCount: 5 }, f)).toBe(false);
    expect(matchesFilter({ ...i, seat1: '别人' }, f)).toBe(false);
  });

  it('空筛选全部通过', () => {
    expect(matchesFilter(item(), EMPTY)).toBe(true);
  });
});

describe('sortArchives', () => {
  const a = item({ roomId: 'a', playedAt: '2024-01-01T00:00:00Z', moveCount: 30 });
  const b = item({ roomId: 'b', playedAt: '2024-02-01T00:00:00Z', moveCount: 10 });
  const c = item({ roomId: 'c', playedAt: '2024-03-01T00:00:00Z', moveCount: 20 });

  it('按时间倒序', () => {
    const r = sortArchives([a, c, b], { field: 'playedAt', order: 'desc' });
    expect(r.map((x) => x.roomId)).toEqual(['c', 'b', 'a']);
  });

  it('按时间正序', () => {
    const r = sortArchives([b, a, c], { field: 'playedAt', order: 'asc' });
    expect(r.map((x) => x.roomId)).toEqual(['a', 'b', 'c']);
  });

  it('按步数倒序', () => {
    const r = sortArchives([a, b, c], { field: 'moveCount', order: 'desc' });
    expect(r.map((x) => x.roomId)).toEqual(['a', 'c', 'b']);
  });

  it('按步数正序', () => {
    const r = sortArchives([a, b, c], { field: 'moveCount', order: 'asc' });
    expect(r.map((x) => x.roomId)).toEqual(['b', 'c', 'a']);
  });

  it('时间相同时按 roomId 兜底（结果稳定）', () => {
    const x = item({ roomId: 'z', playedAt: '2024-01-01T00:00:00Z' });
    const y = item({ roomId: 'a', playedAt: '2024-01-01T00:00:00Z' });
    const r = sortArchives([x, y], { field: 'playedAt', order: 'desc' });
    expect(r.map((i) => i.roomId)).toEqual(['a', 'z']);
  });

  it('不修改传入数组', () => {
    const arr = [a, b];
    const copy = [...arr];
    sortArchives(arr, { field: 'playedAt', order: 'asc' });
    expect(arr).toEqual(copy);
  });
});

describe('queryArchives — 分页', () => {
  const many = Array.from({ length: 10 }, (_, i) =>
    item({
      roomId: `g-${String(i).padStart(2, '0')}`,
      playedAt: new Date(2024, 0, i + 1).toISOString(),
      moveCount: i + 1,
    }),
  );

  it('第一页', () => {
    const r = queryArchives(many, EMPTY, { field: 'playedAt', order: 'asc' }, { limit: 3 });
    expect(r.items.map((x) => x.roomId)).toEqual(['g-00', 'g-01', 'g-02']);
    expect(r.total).toBe(10);
    expect(r.hasMore).toBe(true);
    expect(r.offset).toBe(0);
  });

  it('第二页', () => {
    const r = queryArchives(
      many,
      EMPTY,
      { field: 'playedAt', order: 'asc' },
      { limit: 3, offset: 3 },
    );
    expect(r.items.map((x) => x.roomId)).toEqual(['g-03', 'g-04', 'g-05']);
    expect(r.hasMore).toBe(true);
  });

  it('最后一页 hasMore 为 false', () => {
    const r = queryArchives(
      many,
      EMPTY,
      { field: 'playedAt', order: 'asc' },
      { limit: 3, offset: 9 },
    );
    expect(r.items.length).toBe(1);
    expect(r.hasMore).toBe(false);
  });

  it('offset 超出范围返回空', () => {
    const r = queryArchives(
      many,
      EMPTY,
      { field: 'playedAt', order: 'asc' },
      { limit: 3, offset: 100 },
    );
    expect(r.items).toEqual([]);
    expect(r.hasMore).toBe(false);
    expect(r.total, 'total 仍是筛选后的总数').toBe(10);
  });

  it('total 不受 limit 影响', () => {
    const r = queryArchives(many, EMPTY, { field: 'playedAt', order: 'desc' }, { limit: 1 });
    expect(r.items.length).toBe(1);
    expect(r.total).toBe(10);
  });

  it('limit 为 0 返回空但 total 正确', () => {
    const r = queryArchives(many, EMPTY, { field: 'playedAt', order: 'desc' }, { limit: 0 });
    expect(r.items).toEqual([]);
    expect(r.total).toBe(10);
  });

  it('负数 offset 被夹到 0', () => {
    const r = queryArchives(
      many,
      EMPTY,
      { field: 'playedAt', order: 'asc' },
      { limit: 2, offset: -5 },
    );
    expect(r.offset).toBe(0);
    expect(r.items.length).toBe(2);
  });

  it('筛选与分页组合：total 是筛选后的数量', () => {
    const r = queryArchives(
      many,
      { minMoves: 8 },
      { field: 'playedAt', order: 'asc' },
      { limit: 2 },
    );
    // moveCount 8/9/10 → 3 条
    expect(r.total).toBe(3);
    expect(r.items.length).toBe(2);
    expect(r.hasMore).toBe(true);
  });
});

describe('parseFilter', () => {
  it('空参数返回空筛选', () => {
    const f = parseFilter(new URLSearchParams());
    expect(f.player).toBeUndefined();
    expect(f.result).toBeUndefined();
    expect(f.minMoves).toBeUndefined();
  });

  it('解析全部字段', () => {
    const f = parseFilter(
      new URLSearchParams(
        'player=小明&result=win&from=2024-01-01&to=2024-12-31&minMoves=5&maxMoves=50',
      ),
    );
    expect(f.player).toBe('小明');
    expect(f.result).toBe('win');
    expect(f.from).toBe('2024-01-01');
    expect(f.to).toBe('2024-12-31');
    expect(f.minMoves).toBe(5);
    expect(f.maxMoves).toBe(50);
  });

  it('非法 result 被忽略', () => {
    expect(parseFilter(new URLSearchParams('result=weird')).result).toBeUndefined();
  });

  it('非法数字被忽略', () => {
    const f = parseFilter(new URLSearchParams('minMoves=abc&maxMoves='));
    expect(f.minMoves).toBeUndefined();
    expect(f.maxMoves).toBeUndefined();
  });

  it('空白 player 被忽略', () => {
    expect(parseFilter(new URLSearchParams('player=   ')).player).toBeUndefined();
  });
});

describe('parseSort', () => {
  it('默认按时间倒序', () => {
    const s = parseSort(new URLSearchParams());
    expect(s.field).toBe('playedAt');
    expect(s.order).toBe('desc');
  });

  it('按步数', () => {
    const s = parseSort(new URLSearchParams('sort=moveCount'));
    expect(s.field).toBe('moveCount');
  });

  it('正序', () => {
    const s = parseSort(new URLSearchParams('order=asc'));
    expect(s.order).toBe('asc');
  });

  it('非法字段回退默认', () => {
    const s = parseSort(new URLSearchParams('sort=weird&order=weird'));
    expect(s.field).toBe('playedAt');
    expect(s.order).toBe('desc');
  });
});
