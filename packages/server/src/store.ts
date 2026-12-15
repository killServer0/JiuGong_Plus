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
}

/** 当前快照格式版本 */
export const SNAPSHOT_VERSION = 1;

/** 存储接口 —— 便于测试替换成内存实现 */
export interface RoomStore {
  save(snapshot: RoomSnapshot): Promise<void>;
  load(roomId: RoomId): Promise<RoomSnapshot | null>;
  loadAll(): Promise<RoomSnapshot[]>;
  remove(roomId: RoomId): Promise<void>;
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

/** 基于文件系统的存储 */
export class FileRoomStore implements RoomStore {
  private readonly dir: string;
  /** 串行化写入，避免同一房间并发写产生交错 */
  private readonly writeChains = new Map<RoomId, Promise<void>>();

  constructor(dir: string) {
    this.dir = dir;
  }

  /** 确保目录存在 */
  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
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

    const file = join(this.dir, toFileName(snapshot.roomId));
    const tmp = `${file}.tmp`;

    // 原子写：先写临时文件，再 rename 覆盖
    // 直接写目标文件的话，进程在写到一半时崩溃会留下截断的 JSON
    await writeFile(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
    await rename(tmp, file);
  }

  async load(roomId: RoomId): Promise<RoomSnapshot | null> {
    const file = join(this.dir, toFileName(roomId));
    try {
      const raw = await readFile(file, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isSnapshot(parsed)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async loadAll(): Promise<RoomSnapshot[]> {
    await this.init();

    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }

    const out: RoomSnapshot[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue; // 跳过 .tmp
      try {
        const raw = await readFile(join(this.dir, name), 'utf8');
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
    const file = join(this.dir, toFileName(roomId));
    try {
      await unlink(file);
    } catch {
      // 文件不存在视为成功
    }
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

  async loadAll(): Promise<RoomSnapshot[]> {
    return [...this.data.values()];
  }

  async remove(roomId: RoomId): Promise<void> {
    this.data.delete(roomId);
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
