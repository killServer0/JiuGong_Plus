/**
 * 九宫 Plus · 房间持久化
 *
 * 只持久化**对局本身**（座位、动作流、权威状态），不持久化连接：
 *   - 观战者是连接态，重启后重连即可，写盘没有意义
 *   - `online` 标志也是连接态，重启后一律视为离线
 *
 * 写入策略：**每次动作提交后立即落盘** + **原子写**（先写 .tmp 再 rename）。
 * 对局是低频写入（每手一次），这个开销可以忽略；
 * 换来的是「服务器崩溃后至少能恢复到最后一手」。
 */

import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Action, GameState } from '@jiugong/rules-core';
import type { RoomId } from '@jiugong/protocol';
import type { Seat } from './room.js';

/** 落盘的房间快照 —— 纯 JSON，无 Map / 类实例 */
export interface RoomSnapshot {
  /** 快照格式版本（将来改结构时用于迁移） */
  readonly version: number;
  readonly roomId: RoomId;
  readonly seat1: Seat | null;
  readonly seat2: Seat | null;
  /** 完整动作流（不含 seq，按顺序重放） */
  readonly actions: readonly Action[];
  /** 权威状态快照 */
  readonly state: GameState;
  /** 下一个动作序号 */
  readonly nextSeq: number;
  /** 最后更新时间（ISO 8601） */
  readonly savedAt: string;
  /**
   * 对局是否已结束。
   *
   * 显式存这个字段而不是每次读 `state.status` 判断：
   *   - 归档目录只放已结束的对局，判断频繁，不必反序列化 state
   *   - 将来若扩展 status 取值，归档判定不会跟着漂
   */
  readonly finished: boolean;
}

/** 归档上限默认值：保留最近多少场已结束对局 */
export const DEFAULT_MAX_ARCHIVED = 50;

/**
 * 归档摘要 —— 列表页用。
 *
 * 不含动作流与完整状态：50 场对局每场几十步，全量返回会让列表接口
 * 变成几百 KB 的响应。列表只需要「哪一场、谁下的、走了几步、谁赢了」。
 */
export interface ArchiveSummary {
  readonly roomId: RoomId;
  /** 座位 1 的玩家名（无则 null） */
  readonly seat1: string | null;
  /** 座位 2 的玩家名（无则 null） */
  readonly seat2: string | null;
  /** 总步数 */
  readonly moveCount: number;
  /** 终局状态 */
  readonly status: GameState['status'];
  /** 获胜方（和棋/未完则为 null） */
  readonly winner: 1 | 2 | null;
  /** 首手时间（最早的 savedAt，近似对局开始） */
  readonly playedAt: string;
}

/** 从快照生成摘要 */
export function summarize(snapshot: RoomSnapshot): ArchiveSummary {
  const st = snapshot.state;
  // 内核的 `winner` 只在分出胜负时有值；和棋/未完为 null
  const winner = st.winner === 1 || st.winner === 2 ? st.winner : null;

  return {
    roomId: snapshot.roomId,
    seat1: snapshot.seat1?.name || snapshot.seat1?.playerId || null,
    seat2: snapshot.seat2?.name || snapshot.seat2?.playerId || null,
    moveCount: snapshot.actions.length,
    status: st.status,
    winner,
    playedAt: snapshot.savedAt,
  };
}

/** 当前快照格式版本 */
export const SNAPSHOT_VERSION = 1;

/** 存储接口 —— 便于测试替换成内存实现 */
export interface RoomStore {
  save(snapshot: RoomSnapshot): Promise<void>;
  load(roomId: RoomId): Promise<RoomSnapshot | null>;
  loadAll(): Promise<RoomSnapshot[]>;
  remove(roomId: RoomId): Promise<void>;
  /**
   * 清理多余归档，只保留最近 `maxKeep` 场已结束对局。
   *
   * **进行中的房间永不被清理** —— 它们不是归档，删了玩家就丢局了。
   *
   * @returns 实际删除的数量
   */
  pruneArchived(maxKeep: number): Promise<number>;
  /**
   * 读取全部归档。
   *
   * 与 `loadAll` 分开：`loadAll` 只给「进行中」的房间（启动恢复用），
   * 归档是历史战绩，不应该被恢复到内存里。
   */
  loadArchived(): Promise<RoomSnapshot[]>;
}

/** 房间 id 转成安全文件名（防止路径穿越） */
function toFileName(roomId: RoomId): string {
  // 只保留字母数字、下划线、连字符；其余替换成下划线
  const safe = roomId.replace(/[^A-Za-z0-9_-]/g, '_');
  // 全被替换掉（例如纯中文 roomId）时用哈希兜底，避免多个房间撞名
  if (safe.length === 0 || /^_+$/.test(safe)) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < roomId.length; i++) {
      h ^= roomId.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return `room-${h.toString(16)}.json`;
  }
  return `${safe}.json`;
}

/**
 * 基于文件系统的存储。
 *
 * 目录结构：
 * ```
 * <dir>/
 *   rooms/     进行中或最近动过的房间
 *   archive/   已结束的对局（受 maxKeep 限制）
 * ```
 *
 * 对局结束（state.status !== 'playing'）时写入 archive，
 * 并从 rooms 里删掉 —— 归档是「历史」，不再参与恢复。
 */
export class FileRoomStore implements RoomStore {
  private readonly roomsDir: string;
  private readonly archiveDir: string;
  /** 串行化写入，避免同一房间并发写产生交错 */
  private readonly writeChains = new Map<RoomId, Promise<void>>();

  constructor(dir: string) {
    this.roomsDir = join(dir, 'rooms');
    this.archiveDir = join(dir, 'archive');
  }

  /** 确保目录存在 */
  async init(): Promise<void> {
    await mkdir(this.roomsDir, { recursive: true });
    await mkdir(this.archiveDir, { recursive: true });
  }

  async save(snapshot: RoomSnapshot): Promise<void> {
    const roomId = snapshot.roomId;
    const prev = this.writeChains.get(roomId) ?? Promise.resolve();

    // 排队写：同一个房间的写入串行执行
    const next = prev
      .catch(() => {
        /* 前一次失败不影响后一次 */
      })
      .then(() => this.doWrite(snapshot));

    this.writeChains.set(roomId, next);
    try {
      await next;
    } finally {
      // 链尾清理：只有自己还是链尾时才删除，避免误删别人的
      if (this.writeChains.get(roomId) === next) this.writeChains.delete(roomId);
    }
  }

  private async doWrite(snapshot: RoomSnapshot): Promise<void> {
    await this.init();

    const name = toFileName(snapshot.roomId);
    const targetDir = snapshot.finished ? this.archiveDir : this.roomsDir;
    const otherDir = snapshot.finished ? this.roomsDir : this.archiveDir;

    // 原子写：先写临时文件，再 rename 覆盖
    // 直接写目标文件的话，进程在写到一半时崩溃会留下截断的 JSON
    const file = join(targetDir, name);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
    await rename(tmp, file);

    // 对局刚结束：把 rooms 里的旧版本删掉，避免同一房间同时存在于两个目录
    await unlink(join(otherDir, name)).catch(() => {
      /* 不存在是正常的 */
    });
  }

  async load(roomId: RoomId): Promise<RoomSnapshot | null> {
    const name = toFileName(roomId);

    // 先找进行中的，再找归档
    for (const dir of [this.roomsDir, this.archiveDir]) {
      try {
        const raw = await readFile(join(dir, name), 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (isSnapshot(parsed)) return parsed;
      } catch {
        continue;
      }
    }
    return null;
  }

  /**
   * 读取**进行中**的房间。
   *
   * 启动恢复用这个 —— 已结束的对局不需要恢复到内存里，
   * 它们只是历史存档（要看得先导入）。
   */
  async loadAll(): Promise<RoomSnapshot[]> {
    await this.init();
    return this.readDir(this.roomsDir);
  }

  /** 读取全部归档 */
  async loadArchived(): Promise<RoomSnapshot[]> {
    await this.init();
    return this.readDir(this.archiveDir);
  }

  private async readDir(dir: string): Promise<RoomSnapshot[]> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }

    const out: RoomSnapshot[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue; // 跳过 .tmp
      try {
        const raw = await readFile(join(dir, name), 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (isSnapshot(parsed)) out.push(parsed);
      } catch {
        // 单个文件坏了不影响其它房间
        continue;
      }
    }
    return out;
  }

  async remove(roomId: RoomId): Promise<void> {
    const name = toFileName(roomId);
    await unlink(join(this.roomsDir, name)).catch(() => {});
    await unlink(join(this.archiveDir, name)).catch(() => {});
  }

  /**
   * 清理多余归档：按 `savedAt` 从旧到新删，只留最近 `maxKeep` 场。
   *
   * ⚠️ **只动 archive 目录**，进行中的房间一个不碰。
   */
  async pruneArchived(maxKeep: number): Promise<number> {
    if (!Number.isFinite(maxKeep) || maxKeep < 0) return 0;

    const archived = await this.loadArchived();

    // 按时间升序（最旧的在前）
    archived.sort((a, b) => {
      const ta = Date.parse(a.savedAt) || 0;
      const tb = Date.parse(b.savedAt) || 0;
      return ta - tb;
    });

    const overflow = archived.length - Math.floor(maxKeep);
    if (overflow <= 0) return 0;

    let removed = 0;
    for (const snap of archived.slice(0, overflow)) {
      try {
        await unlink(join(this.archiveDir, toFileName(snap.roomId)));
        removed++;
      } catch {
        /* 已经被删了就算成功 */
      }
    }
    return removed;
  }
}

/** 内存存储 —— 测试用，不落盘 */
export class MemoryRoomStore implements RoomStore {
  private readonly data = new Map<RoomId, RoomSnapshot>();

  async save(snapshot: RoomSnapshot): Promise<void> {
    // 存副本，防止调用方后续修改影响已存数据
    this.data.set(snapshot.roomId, JSON.parse(JSON.stringify(snapshot)) as RoomSnapshot);
  }

  async load(roomId: RoomId): Promise<RoomSnapshot | null> {
    return this.data.get(roomId) ?? null;
  }

  /**
   * 只返回**进行中**的房间，与 FileRoomStore 的语义保持一致。
   *
   * ⚠️ 这里曾经返回全部快照（含已结束的），导致：
   *   - 启动恢复把几百场历史对局也读进内存
   *   - 玩家连上来会看到「已经结束的对局」
   *
   * 语义不一致比实现错误更隐蔽 —— FileRoomStore 因为目录分离「碰巧」是对的，
   * 而 MemoryRoomStore 在测试里表现出的行为与生产不同。
   */
  async loadAll(): Promise<RoomSnapshot[]> {
    return [...this.data.values()].filter((s) => !s.finished);
  }

  async remove(roomId: RoomId): Promise<void> {
    this.data.delete(roomId);
  }

  /** 与 FileRoomStore 语义一致：只返回已结束的 */
  async loadArchived(): Promise<RoomSnapshot[]> {
    return [...this.data.values()].filter((s) => s.finished);
  }

  /** 与 FileRoomStore 语义一致：只清已结束的，进行中的永不动 */
  async pruneArchived(maxKeep: number): Promise<number> {
    if (!Number.isFinite(maxKeep) || maxKeep < 0) return 0;

    const finished = [...this.data.values()]
      .filter((s) => s.finished)
      .sort((a, b) => (Date.parse(a.savedAt) || 0) - (Date.parse(b.savedAt) || 0));

    const overflow = finished.length - Math.floor(maxKeep);
    if (overflow <= 0) return 0;

    let removed = 0;
    for (const snap of finished.slice(0, overflow)) {
      this.data.delete(snap.roomId);
      removed++;
    }
    return removed;
  }
}

/** 结构校验 —— 坏文件不能让启动崩溃 */
export function isSnapshot(v: unknown): v is RoomSnapshot {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Partial<RoomSnapshot>;

  if (typeof s.roomId !== 'string') return false;
  if (!Array.isArray(s.actions)) return false;
  if (typeof s.nextSeq !== 'number') return false;
  if (typeof s.state !== 'object' || s.state === null) return false;

  const st = s.state as Partial<GameState>;
  if (!Array.isArray(st.cells) || st.cells.length !== 81) return false;
  if (!Array.isArray(st.owners) || st.owners.length !== 9) return false;
  if (typeof st.turn !== 'number') return false;

  return true;
}
