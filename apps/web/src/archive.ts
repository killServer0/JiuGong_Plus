/**
 * 九宫 Plus · Web 宿主 —— 归档浏览器
 *
 * 从服务器拉历史对局列表，点开任意一场直接回放。
 *
 * 功能：
 *   - 筛选：玩家名、结果类型
 *   - 分页：上一页 / 下一页（offset 分页）
 *   - 删除单场（二次确认）
 *
 * 数据流：
 *   GET /archive?player=&result=&limit=&offset=  → 摘要列表
 *   GET /archive/:roomId                          → 完整存档
 *   DELETE /archive/:roomId                       → 删除
 *
 * 不在本地缓存动作流：列表可能有几十场，只按需拉取单场。
 */

import { ReplayPlayer } from './replay.js';
import { parseSave } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';

/** 与服务器 GET /archive 的响应对应 */
interface ArchiveItem {
  readonly roomId: string;
  readonly seat1: string | null;
  readonly seat2: string | null;
  readonly moveCount: number;
  readonly status: string;
  readonly winner: 1 | 2 | null;
  readonly playedAt: string;
}

interface ArchiveListResponse {
  readonly ok: boolean;
  readonly persistent?: boolean;
  readonly total?: number;
  readonly offset?: number;
  readonly hasMore?: boolean;
  readonly archives?: ArchiveItem[];
}

/** 与服务器 GET /archive/:roomId 的响应对应 */
interface ArchiveDetailResponse {
  readonly ok: boolean;
  readonly roomId?: string;
  readonly finished?: boolean;
  readonly save?: unknown;
}

export interface ArchiveBrowserOptions {
  /** 关闭浏览器 */
  readonly onClose?: (() => void) | undefined;
  /** 每页条数，默认 20 */
  readonly pageSize?: number | undefined;
}

/** 筛选条件（与服务器 query 参数一一对应） */
export interface ArchiveQuery {
  player: string;
  result: '' | 'win' | 'draw' | 'unfinished';
}

/** 状态文案 */
export function statusText(item: ArchiveItem): string {
  if (item.status === 'draw') return '和棋';
  if (item.winner === 1) return `${item.seat1 ?? 'A'} 胜`;
  if (item.winner === 2) return `${item.seat2 ?? 'B'} 胜`;
  if (item.status === 'playing') return '未完';
  return item.status;
}

/** 时间格式化（本地时区，精确到分钟） */
export function formatTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '——';
  const d = new Date(t);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 把筛选条件拼成 query string */
export function buildQuery(q: ArchiveQuery, pageSize: number, offset: number): string {
  const p = new URLSearchParams();
  if (q.player.trim()) p.set('player', q.player.trim());
  if (q.result) p.set('result', q.result);
  p.set('limit', String(pageSize));
  p.set('offset', String(Math.max(0, offset)));
  return p.toString();
}

/**
 * 归档浏览器。
 *
 * 两态：列表 / 回放。点开一场时在同一容器里换成回放器，
 * 关闭回放回到列表（不重新拉取，省一次请求）。
 */
export class ArchiveBrowser {
  private readonly root: HTMLElement;
  private readonly opts: ArchiveBrowserOptions;
  private readonly serverUrl: string;
  private readonly pageSize: number;

  private items: ArchiveItem[] = [];
  private total = 0;
  private offset = 0;
  private hasMore = false;
  private query: ArchiveQuery = { player: '', result: '' };

  private listEl: HTMLElement | null = null;
  private messageEl: HTMLElement | null = null;
  private pagerEl: HTMLElement | null = null;
  private playerHost: HTMLElement | null = null;
  private player: ReplayPlayer | null = null;

  constructor(root: HTMLElement, serverUrl: string, opts: ArchiveBrowserOptions = {}) {
    this.root = root;
    this.serverUrl = serverUrl;
    this.opts = opts;
    this.pageSize = opts.pageSize ?? 20;
    this.build();
  }

  /** 从服务器加载当前页 */
  async refresh(): Promise<void> {
    this.hidePlayer();
    this.showMessage('加载中…');

    try {
      const qs = buildQuery(this.query, this.pageSize, this.offset);
      const res = await fetch(`${this.httpBase()}/archive?${qs}`, {
        headers: { accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const body = (await res.json()) as ArchiveListResponse;

      if (body.persistent === false) {
        this.showMessage('服务端未启用持久化，没有历史对局');
        return;
      }

      this.items = body.archives ?? [];
      this.total = body.total ?? 0;
      this.hasMore = body.hasMore ?? false;

      if (this.total === 0) {
        this.showMessage(this.hasFilter() ? '没有符合条件的对局' : '还没有历史对局');
        return;
      }

      this.renderList();
    } catch (e: unknown) {
      this.showMessage(
        `加载失败：${e instanceof Error ? e.message : String(e)}`,
        true,
      );
    }
  }

  /** 打开某一场回放 */
  async openReplay(roomId: string): Promise<void> {
    this.showMessage('加载对局…');

    try {
      const res = await fetch(`${this.httpBase()}/archive/${encodeURIComponent(roomId)}`, {
        headers: { accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const body = (await res.json()) as ArchiveDetailResponse;
      if (!body.ok || body.save === undefined) {
        throw new Error('响应缺少存档');
      }

      // 走内核校验 —— 服务端给的存档同样不能盲信
      const parsed = parseSave(JSON.stringify(body.save));
      if (!parsed.ok) {
        this.showMessage(`存档无法回放：${parsed.reason}`, true);
        return;
      }

      this.showPlayer(parsed.save.actions as Action[], roomId);
    } catch (e: unknown) {
      this.showMessage(
        `加载失败：${e instanceof Error ? e.message : String(e)}`,
        true,
      );
    }
  }

  /** 删除一场归档 */
  async remove(roomId: string): Promise<boolean> {
    try {
      const res = await fetch(`${this.httpBase()}/archive/${encodeURIComponent(roomId)}`, {
        method: 'DELETE',
        headers: { accept: 'application/json' },
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { reason?: string };
        this.showMessage(`删除失败：${body.reason ?? `HTTP ${res.status}`}`, true);
        return false;
      }

      // 删掉当前页最后一条时回退一页，避免停在空白页
      if (this.items.length === 1 && this.offset > 0) {
        this.offset = Math.max(0, this.offset - this.pageSize);
      }
      await this.refresh();
      return true;
    } catch (e: unknown) {
      this.showMessage(
        `删除失败：${e instanceof Error ? e.message : String(e)}`,
        true,
      );
      return false;
    }
  }

  /** 跳转页码（0 基） */
  async goPage(page: number): Promise<void> {
    this.offset = Math.max(0, page * this.pageSize);
    await this.refresh();
  }

  /** 设置筛选条件（会回到第 1 页） */
  async setQuery(q: Partial<ArchiveQuery>): Promise<void> {
    this.query = { ...this.query, ...q };
    this.offset = 0;
    await this.refresh();
  }

  /** 当前列表（测试可读） */
  getItems(): readonly ArchiveItem[] {
    return this.items;
  }

  /** 当前分页状态（测试可读） */
  getPaging(): { total: number; offset: number; hasMore: boolean; pageSize: number } {
    return {
      total: this.total,
      offset: this.offset,
      hasMore: this.hasMore,
      pageSize: this.pageSize,
    };
  }

  /** 销毁 */
  destroy(): void {
    this.player?.destroy();
    this.player = null;
    this.root.replaceChildren();
  }

  /* ---------------------------------------------------------------- */

  /** 把 ws:// 换成 http://，用于同端口的 HTTP 接口 */
  private httpBase(): string {
    return this.serverUrl
      .replace(/^ws:/, 'http:')
      .replace(/^wss:/, 'https:')
      .replace(/\/+$/, '');
  }

  private hasFilter(): boolean {
    return this.query.player.trim() !== '' || this.query.result !== '';
  }

  private build(): void {
    const wrap = document.createElement('div');
    wrap.className = 'jg-archive';
    wrap.setAttribute('data-testid', 'archive-panel');

    /* 顶栏 */
    const head = document.createElement('div');
    head.className = 'jg-archive-head';

    const title = document.createElement('strong');
    title.textContent = '历史对局';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'jg-btn';
    refreshBtn.textContent = '刷新';
    refreshBtn.setAttribute('data-testid', 'archive-refresh');
    refreshBtn.addEventListener('click', () => {
      void this.refresh();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'jg-btn jg-btn--ghost';
    closeBtn.textContent = '关闭';
    closeBtn.setAttribute('data-testid', 'archive-close');
    closeBtn.addEventListener('click', () => {
      this.hidePlayer();
      this.opts.onClose?.();
    });

    head.append(title, refreshBtn, closeBtn);

    /* 筛选栏 */
    const filterBar = document.createElement('div');
    filterBar.className = 'jg-archive-filter';

    const playerInput = document.createElement('input');
    playerInput.type = 'search';
    playerInput.className = 'jg-input';
    playerInput.placeholder = '玩家名';
    playerInput.setAttribute('data-testid', 'archive-filter-player');
    // 输入防抖：不要每敲一个字就请求一次
    let debounce: number | null = null;
    playerInput.addEventListener('input', () => {
      if (debounce !== null) window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        void this.setQuery({ player: playerInput.value });
      }, 300);
    });

    const resultSelect = document.createElement('select');
    resultSelect.className = 'jg-input';
    resultSelect.setAttribute('data-testid', 'archive-filter-result');
    for (const [value, label] of [
      ['', '全部结果'],
      ['win', '有胜负'],
      ['draw', '和棋'],
      ['unfinished', '未完'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      resultSelect.append(opt);
    }
    resultSelect.addEventListener('change', () => {
      void this.setQuery({ result: resultSelect.value as ArchiveQuery['result'] });
    });

    filterBar.append(playerInput, resultSelect);

    this.messageEl = document.createElement('div');
    this.messageEl.className = 'jg-archive-msg';
    this.messageEl.setAttribute('data-testid', 'archive-message');

    this.listEl = document.createElement('div');
    this.listEl.className = 'jg-archive-list';
    this.listEl.setAttribute('data-testid', 'archive-list');

    this.pagerEl = document.createElement('div');
    this.pagerEl.className = 'jg-archive-pager';
    this.pagerEl.setAttribute('data-testid', 'archive-pager');
    this.pagerEl.style.display = 'none';

    wrap.append(head, filterBar, this.messageEl, this.listEl, this.pagerEl);
    this.root.replaceChildren(wrap);
  }

  private showMessage(text: string, isError = false): void {
    if (!this.messageEl) return;
    this.messageEl.textContent = text;
    this.messageEl.dataset['error'] = isError ? 'true' : 'false';
    this.messageEl.style.display = text ? '' : 'none';

    if (this.listEl) this.listEl.style.display = 'none';
    if (this.pagerEl) this.pagerEl.style.display = 'none';
    this.hidePlayer();
  }

  /** 收起回放器（回到列表时用） */
  private hidePlayer(): void {
    if (this.player) {
      this.player.destroy();
      this.player = null;
    }
    if (this.playerHost) {
      this.playerHost.remove();
      this.playerHost = null;
    }
  }

  private renderList(): void {
    if (!this.listEl || !this.messageEl || !this.pagerEl) return;

    this.messageEl.style.display = 'none';
    this.listEl.style.display = '';
    this.listEl.replaceChildren();

    for (const item of this.items) {
      const row = document.createElement('div');
      row.className = 'jg-archive-row';
      row.setAttribute('data-testid', `archive-item-${item.roomId}`);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'jg-archive-open';
      openBtn.setAttribute('data-testid', `archive-open-${item.roomId}`);

      const time = document.createElement('span');
      time.className = 'jg-archive-time';
      time.textContent = formatTime(item.playedAt);

      const who = document.createElement('span');
      who.className = 'jg-archive-who';
      who.textContent = `${item.seat1 ?? 'A'} vs ${item.seat2 ?? 'B'}`;

      const meta = document.createElement('span');
      meta.className = 'jg-archive-meta';
      meta.textContent = `${item.moveCount} 步 · ${statusText(item)}`;

      openBtn.append(time, who, meta);
      openBtn.addEventListener('click', () => {
        void this.openReplay(item.roomId);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'jg-archive-del';
      delBtn.textContent = '删除';
      delBtn.title = '删除这场对局';
      delBtn.setAttribute('data-testid', `archive-del-${item.roomId}`);
      delBtn.addEventListener('click', () => {
        // 二次确认：删除不可恢复
        if (!window.confirm(`删除对局「${item.roomId}」？此操作不可恢复。`)) return;
        void this.remove(item.roomId);
      });

      row.append(openBtn, delBtn);
      this.listEl.append(row);
    }

    this.renderPager();
  }

  private renderPager(): void {
    if (!this.pagerEl) return;

    const pageCount = Math.max(1, Math.ceil(this.total / this.pageSize));
    const current = Math.floor(this.offset / this.pageSize) + 1;

    // 只有一页时不显示分页条
    if (pageCount <= 1) {
      this.pagerEl.style.display = 'none';
      return;
    }

    this.pagerEl.style.display = '';
    this.pagerEl.replaceChildren();

    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'jg-btn';
    prev.textContent = '上一页';
    prev.setAttribute('data-testid', 'archive-prev');
    prev.disabled = current <= 1;
    prev.addEventListener('click', () => {
      void this.goPage(current - 2);
    });

    const label = document.createElement('span');
    label.className = 'jg-archive-page-label';
    label.setAttribute('data-testid', 'archive-page-label');
    label.textContent = `${current} / ${pageCount}　（共 ${this.total} 场）`;

    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'jg-btn';
    next.textContent = '下一页';
    next.setAttribute('data-testid', 'archive-next');
    next.disabled = !this.hasMore;
    next.addEventListener('click', () => {
      void this.goPage(current);
    });

    this.pagerEl.append(prev, label, next);
  }

  private showPlayer(actions: readonly Action[], roomId: string): void {
    if (!this.listEl || !this.messageEl || !this.pagerEl) return;

    this.messageEl.style.display = 'none';
    this.listEl.style.display = 'none';
    this.pagerEl.style.display = 'none';

    this.hidePlayer();

    this.playerHost = document.createElement('div');
    this.listEl.after(this.playerHost);

    this.player = new ReplayPlayer(this.playerHost, {
      title: `归档回放 · ${roomId}`,
      onClose: () => {
        this.hidePlayer();
        // 回到列表（不重新拉取）
        this.renderList();
      },
    });
    this.player.load(actions);
  }
}
