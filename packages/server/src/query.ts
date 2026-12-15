/**
 * 归档查询：筛选、分页、排序。
 *
 * 为什么单独拆出来：
 *   - 这些是**纯函数**，不依赖存储与网络，可以密集单测
 *   - HTTP 层只负责解析参数、调用这里、序列化结果
 */

import type { ArchiveSummary } from './store.js';

/** 排序字段 */
export type ArchiveSortField = 'playedAt' | 'moveCount';
export type SortOrder = 'asc' | 'desc';

/** 筛选条件 */
export interface ArchiveFilter {
  /** 玩家名/id 模糊匹配（座位 1 或座位 2 任一命中即可） */
  readonly player?: string | undefined;
  /** 胜负筛选：'win' 只看有胜者的，'draw' 只看和棋，'unfinished' 只看未完 */
  readonly result?: 'win' | 'draw' | 'unfinished' | undefined;
  /** 起始时间（含），ISO 字符串 */
  readonly from?: string | undefined;
  /** 结束时间（含），ISO 字符串 */
  readonly to?: string | undefined;
  /** 最少步数（含） */
  readonly minMoves?: number | undefined;
  /** 最多步数（含） */
  readonly maxMoves?: number | undefined;
}

/** 分页参数 */
export interface ArchivePage {
  /** 跳过多少条 */
  readonly offset?: number | undefined;
  /** 取多少条（已由调用方夹到合法范围） */
  readonly limit: number;
}

/** 排序参数 */
export interface ArchiveSort {
  readonly field: ArchiveSortField;
  readonly order: SortOrder;
}

/** 分页结果 */
export interface PagedResult<T> {
  readonly items: T[];
  /** 筛选后的总数（不受 limit 影响） */
  readonly total: number;
  /** 实际使用的 offset */
  readonly offset: number;
  /** 还有没有下一页 */
  readonly hasMore: boolean;
}

/** 判断一条归档是否满足筛选条件 */
export function matchesFilter(item: ArchiveSummary, f: ArchiveFilter): boolean {
  // 玩家名模糊匹配（大小写不敏感）
  if (f.player) {
    const needle = f.player.toLowerCase();
    const a = (item.seat1 ?? '').toLowerCase();
    const b = (item.seat2 ?? '').toLowerCase();
    if (!a.includes(needle) && !b.includes(needle)) return false;
  }

  // 结果类型
  if (f.result) {
    if (f.result === 'win') {
      if (item.winner === null) return false;
    } else if (f.result === 'draw') {
      if (item.status !== 'draw') return false;
    } else if (f.result === 'unfinished') {
      if (item.status !== 'playing') return false;
    }
  }

  // 时间范围
  const t = Date.parse(item.playedAt) || 0;
  if (f.from) {
    const from = Date.parse(f.from);
    if (Number.isFinite(from) && t < from) return false;
  }
  if (f.to) {
    const to = Date.parse(f.to);
    if (Number.isFinite(to) && t > to) return false;
  }

  // 步数范围
  if (typeof f.minMoves === 'number' && item.moveCount < f.minMoves) return false;
  if (typeof f.maxMoves === 'number' && item.moveCount > f.maxMoves) return false;

  return true;
}

/** 排序（稳定：时间相同时按 roomId 兜底，保证结果可复现） */
export function sortArchives(items: ArchiveSummary[], sort: ArchiveSort): ArchiveSummary[] {
  const dir = sort.order === 'asc' ? 1 : -1;

  return [...items].sort((x, y) => {
    let cmp = 0;
    if (sort.field === 'playedAt') {
      cmp = (Date.parse(x.playedAt) || 0) - (Date.parse(y.playedAt) || 0);
    } else {
      cmp = x.moveCount - y.moveCount;
    }

    if (cmp !== 0) return cmp * dir;
    // 兜底：保证同一时间/步数的多条记录顺序稳定
    return x.roomId < y.roomId ? -1 : x.roomId > y.roomId ? 1 : 0;
  });
}

/** 筛选 → 排序 → 分页 */
export function queryArchives(
  items: readonly ArchiveSummary[],
  filter: ArchiveFilter,
  sort: ArchiveSort,
  page: ArchivePage,
): PagedResult<ArchiveSummary> {
  const filtered = items.filter((i) => matchesFilter(i, filter));
  const sorted = sortArchives([...filtered], sort);

  const offset = Math.max(0, Math.floor(page.offset ?? 0));
  const limit = Math.max(0, Math.floor(page.limit));
  const slice = sorted.slice(offset, offset + limit);

  return {
    items: slice,
    total: sorted.length,
    offset,
    hasMore: offset + slice.length < sorted.length,
  };
}

/** 从查询参数解析筛选条件（宽松：坏参数忽略而不是报错） */
export function parseFilter(params: URLSearchParams): ArchiveFilter {
  const player = params.get('player')?.trim();
  const rawResult = params.get('result');
  const result =
    rawResult === 'win' || rawResult === 'draw' || rawResult === 'unfinished'
      ? rawResult
      : undefined;

  const num = (key: string): number | undefined => {
    const raw = params.get(key);
    if (raw === null || raw.trim() === '') return undefined;
    const v = Number(raw);
    return Number.isFinite(v) ? v : undefined;
  };

  return {
    player: player || undefined,
    result,
    from: params.get('from') || undefined,
    to: params.get('to') || undefined,
    minMoves: num('minMoves'),
    maxMoves: num('maxMoves'),
  };
}

/** 从查询参数解析排序（默认 playedAt desc） */
export function parseSort(params: URLSearchParams): ArchiveSort {
  const rawField = params.get('sort');
  const field: ArchiveSortField = rawField === 'moveCount' ? 'moveCount' : 'playedAt';
  const order: SortOrder = params.get('order') === 'asc' ? 'asc' : 'desc';
  return { field, order };
}
