/**
 * 九宫 Plus · 归档浏览器 —— 纯函数单元测试
 *
 * `statusText` / `formatTime` 是展示逻辑，不需要起浏览器。
 * 在 e2e 里硬造终局太麻烦（要凑出完整的合法动作序列），
 * 这里直接测函数本身。
 */

import { describe, expect, it } from 'vitest';
import { statusText, formatTime } from '../../src/archive.js';

/** 构造归档项 */
function item(over: Partial<Parameters<typeof statusText>[0]> = {}) {
  return {
    roomId: 'r',
    seat1: '甲' as string | null,
    seat2: '乙' as string | null,
    moveCount: 3,
    status: 'playing',
    winner: null as 1 | 2 | null,
    playedAt: '2024-01-01T00:00:00Z',
    ...over,
  };
}

describe('statusText', () => {
  it('A 胜', () => {
    expect(statusText(item({ status: 'won', winner: 1 }))).toBe('甲 胜');
  });

  it('B 胜', () => {
    expect(statusText(item({ status: 'won', winner: 2 }))).toBe('乙 胜');
  });

  it('和棋', () => {
    expect(statusText(item({ status: 'draw', winner: null }))).toBe('和棋');
  });

  it('按占领数获胜也算胜者', () => {
    expect(statusText(item({ status: 'count-won', winner: 1 }))).toBe('甲 胜');
  });

  it('未完', () => {
    expect(statusText(item({ status: 'playing', winner: null }))).toBe('未完');
  });

  it('没有名字时用 A / B 兜底', () => {
    expect(statusText(item({ status: 'won', winner: 1, seat1: null }))).toBe('A 胜');
    expect(statusText(item({ status: 'won', winner: 2, seat2: null }))).toBe('B 胜');
  });

  it('未知状态原样返回（不崩）', () => {
    expect(statusText(item({ status: 'weird' }))).toBe('weird');
  });
});

describe('formatTime', () => {
  it('把 ISO 时间格式化成 yyyy-MM-dd HH:mm', () => {
    const s = formatTime('2024-03-01T10:00:00Z');
    // 只验证结构，不写死时区偏移（测试机时区可能不同）
    expect(s).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('非法时间返回占位符', () => {
    expect(formatTime('')).toBe('——');
    expect(formatTime('not a date')).toBe('——');
  });

  it('个位数月日时补零', () => {
    const s = formatTime('2024-01-02T03:04:00Z');
    expect(s).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // 月和日、时和分都是两位
    expect(s.slice(5, 7)).toMatch(/^\d{2}$/);
    expect(s.slice(8, 10)).toMatch(/^\d{2}$/);
  });
});
