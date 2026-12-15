/**
 * 九宫 Plus · Web 宿主 —— 归档浏览器
 *
 * 从服务器拉历史对局列表，点开任意一场直接回放。
 *
 * 数据流：
 *   GET /archive          → 摘要列表（不含动作流）
 *   GET /archive/:roomId  → 完整存档 → 交给 ReplayPlayer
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

  private items: ArchiveItem[] = [];
  private listEl: HTMLElement | null = null;
  private player: ReplayPlayer | null = null;
  private messageEl: HTMLElement | null = null;

  constructor(root: HTMLElement, serverUrl: string, opts: ArchiveBrowserOptions = {}) {
    this.root = root;
    this.serverUrl = serverUrl;
    this.opts = opts;
    this.build();
  }

  /** 从服务器加载列表 */
  async refresh(): Promise<void> {
    this.showMessage('加载中…');

    try {
      const res = await fetch(`${this.httpBase()}/archive`, {
        headers: { accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const body = (await res.json()) as ArchiveListResponse;

      if (body.persistent === false) {
        this.showMessage('服务端未启用持久化，没有历史对局');
        return;
      }

      this.items = body.archives ?? [];
      if (this.items.length === 0) {
        this.showMessage('还没有历史对局');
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

  /** 当前列表（测试可读） */
  getItems(): readonly ArchiveItem[] {
    return this.items;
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

  private build(): void {
    const wrap = document.createElement('div');
    wrap.className = 'jg-archive';
    wrap.setAttribute('data-testid', 'archive-panel');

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
      this.player?.destroy();
      this.player = null;
      this.opts.onClose?.();
    });

    head.append(title, refreshBtn, closeBtn);

    this.messageEl = document.createElement('div');
    this.messageEl.className = 'jg-archive-msg';
    this.messageEl.setAttribute('data-testid', 'archive-message');

    this.listEl = document.createElement('div');
    this.listEl.className = 'jg-archive-list';
    this.listEl.setAttribute('data-testid', 'archive-list');

    wrap.append(head, this.messageEl, this.listEl);
    this.root.replaceChildren(wrap);
  }

  private showMessage(text: string, isError = false): void {
    if (!this.messageEl) return;
    this.messageEl.textContent = text;
    this.messageEl.dataset['error'] = isError ? 'true' : 'false';
    this.messageEl.style.display = text ? '' : 'none';

    if (this.listEl) this.listEl.style.display = 'none';
    // 有消息时把回放器收起来
    if (this.player) {
      this.player.destroy();
      this.player = null;
    }
  }

  private renderList(): void {
    if (!this.listEl || !this.messageEl) return;

    this.messageEl.style.display = 'none';
    this.listEl.style.display = '';
    this.listEl.replaceChildren();

    for (const item of this.items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'jg-archive-row';
      row.setAttribute('data-testid', `archive-item-${item.roomId}`);

      const time = document.createElement('span');
      time.className = 'jg-archive-time';
      time.textContent = formatTime(item.playedAt);

      const who = document.createElement('span');
      who.className = 'jg-archive-who';
      who.textContent = `${item.seat1 ?? 'A'} vs ${item.seat2 ?? 'B'}`;

      const meta = document.createElement('span');
      meta.className = 'jg-archive-meta';
      meta.textContent = `${item.moveCount} 步 · ${statusText(item)}`;

      row.append(time, who, meta);
      row.addEventListener('click', () => {
        void this.openReplay(item.roomId);
      });

      this.listEl.append(row);
    }
  }

  private showPlayer(actions: readonly Action[], roomId: string): void {
    if (!this.listEl || !this.messageEl) return;

    this.messageEl.style.display = 'none';
    this.listEl.style.display = 'none';

    // 回放器挂在一个临时容器里，替换列表位置
    const host = document.createElement('div');
    this.listEl.after(host);

    this.player?.destroy();
    this.player = new ReplayPlayer(host, {
      title: `归档回放 · ${roomId}`,
      onClose: () => {
        this.player?.destroy();
        this.player = null;
        host.remove();
        // 回到列表（不重新拉取）
        this.renderList();
      },
    });
    this.player.load(actions);
  }
}
