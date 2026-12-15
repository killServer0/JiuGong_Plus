/**
 * 九宫 Plus · 归档清理 + 观战者上限
 *
 * 归档：对局结束后进 archive/，只保留最近 N 场（默认 50）。
 * 上限：单房间观战者默认最多 10 人。
 *
 * 两个功能的共同点是「**不能误伤**」：
 *   - 归档清理不能删进行中的房间
 *   - 观战上限不能把已在里面的人挤出去
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInitialState } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
import {
  FileRoomStore,
  MemoryRoomStore,
  SNAPSHOT_VERSION,
  DEFAULT_MAX_ARCHIVED,
  type RoomSnapshot,
} from '../src/store.js';
import {
  createRoom,
  joinAsSpectator,
  joinRoom,
  roomSummary,
  spectatorIds,
} from '../src/room.js';
import { GameServer, DEFAULT_MAX_SPECTATORS } from '../src/server.js';
import { WebSocket } from 'ws';
import { encode } from '@jiugong/protocol';
import type { ServerMessage } from '@jiugong/protocol';

/** 构造快照 */
function makeSnapshot(
  roomId: string,
  overrides: Partial<{
    finished: boolean;
    savedAt: string;
    actions: Action[];
    nextSeq: number;
  }> = {},
): RoomSnapshot {
  return {
    version: SNAPSHOT_VERSION,
    roomId,
    seat1: null,
    seat2: null,
    actions: overrides.actions ?? [],
    state: createInitialState(),
    nextSeq: overrides.nextSeq ?? 0,
    savedAt: overrides.savedAt ?? new Date().toISOString(),
    finished: overrides.finished ?? false,
  };
}

describe('默认值', () => {
  it('归档默认保留 50 场', () => {
    expect(DEFAULT_MAX_ARCHIVED).toBe(50);
  });

  it('观战者默认上限 10 人', () => {
    expect(DEFAULT_MAX_SPECTATORS).toBe(10);
  });
});

describe('MemoryRoomStore 归档清理', () => {
  it('只清已结束的，进行中的永不动', async () => {
    const store = new MemoryRoomStore();

    // 3 场进行中
    for (const id of ['live-1', 'live-2', 'live-3']) {
      await store.save(makeSnapshot(id, { finished: false }));
    }
    // 5 场已结束
    for (let i = 0; i < 5; i++) {
      await store.save(
        makeSnapshot(`done-${i}`, {
          finished: true,
          savedAt: new Date(2020, 0, i + 1).toISOString(),
        }),
      );
    }

    const removed = await store.pruneArchived(2);
    expect(removed, '5 场归档保留 2 场 → 删 3 场').toBe(3);

    // 进行中的都还在
    for (const id of ['live-1', 'live-2', 'live-3']) {
      expect(await store.load(id), `${id} 不该被删`).not.toBeNull();
    }

    // 归档只剩最新的 2 场
    const remaining = await store.loadArchived();
    expect(remaining.length).toBe(2);
    expect(remaining.map((s) => s.roomId).sort()).toEqual(['done-3', 'done-4']);
  });

  it('数量不超限时不删任何东西', async () => {
    const store = new MemoryRoomStore();
    await store.save(makeSnapshot('a', { finished: true }));
    await store.save(makeSnapshot('b', { finished: true }));

    expect(await store.pruneArchived(5)).toBe(0);
    expect((await store.loadArchived()).length).toBe(2);
  });

  it('maxKeep 为 0 时清空全部归档，但保留进行中的', async () => {
    const store = new MemoryRoomStore();
    await store.save(makeSnapshot('live', { finished: false }));
    await store.save(makeSnapshot('done', { finished: true }));

    expect(await store.pruneArchived(0)).toBe(1);

    // 归档被清空
    expect((await store.loadArchived()).length).toBe(0);
    // 进行中的还在
    const live = await store.loadAll();
    expect(live.length).toBe(1);
    expect(live[0]!.roomId).toBe('live');
  });

  it('按 savedAt 从旧到新删', async () => {
    const store = new MemoryRoomStore();
    await store.save(makeSnapshot('old', { finished: true, savedAt: '2020-01-01T00:00:00Z' }));
    await store.save(makeSnapshot('mid', { finished: true, savedAt: '2021-01-01T00:00:00Z' }));
    await store.save(makeSnapshot('new', { finished: true, savedAt: '2022-01-01T00:00:00Z' }));

    await store.pruneArchived(1);

    const left = await store.loadArchived();
    expect(left.length).toBe(1);
    expect(left[0]!.roomId, '应保留最新的').toBe('new');
  });

  it('负数或非法 maxKeep 不删任何东西', async () => {
    const store = new MemoryRoomStore();
    await store.save(makeSnapshot('a', { finished: true }));

    expect(await store.pruneArchived(-1)).toBe(0);
    expect(await store.pruneArchived(Number.NaN)).toBe(0);
    expect((await store.loadArchived()).length).toBe(1);
  });
});

describe('FileRoomStore 归档目录分离', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'jg-arch-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('进行中进 rooms/，已结束进 archive/', async () => {
    const store = new FileRoomStore(dir);

    await store.save(makeSnapshot('live', { finished: false }));
    await store.save(makeSnapshot('done', { finished: true }));

    const rooms = await readdir(join(dir, 'rooms'));
    const archive = await readdir(join(dir, 'archive'));

    expect(rooms).toEqual(['live.json']);
    expect(archive).toEqual(['done.json']);
  });

  it('对局结束后从 rooms/ 移到 archive/（不重复存在）', async () => {
    const store = new FileRoomStore(dir);

    // 先进行中
    await store.save(makeSnapshot('game', { finished: false }));
    expect(await readdir(join(dir, 'rooms'))).toContain('game.json');

    // 结束后再存
    await store.save(makeSnapshot('game', { finished: true }));

    expect(await readdir(join(dir, 'rooms'))).not.toContain('game.json');
    expect(await readdir(join(dir, 'archive'))).toContain('game.json');
  });

  it('loadAll 只返回进行中的房间（归档不参与恢复）', async () => {
    const store = new FileRoomStore(dir);
    await store.save(makeSnapshot('live', { finished: false }));
    await store.save(makeSnapshot('done', { finished: true }));

    const all = await store.loadAll();
    expect(all.length, '只应有进行中的那一场').toBe(1);
    expect(all[0]!.roomId).toBe('live');
  });

  it('loadArchived 只返回归档', async () => {
    const store = new FileRoomStore(dir);
    await store.save(makeSnapshot('live', { finished: false }));
    await store.save(makeSnapshot('done', { finished: true }));

    const archived = await store.loadArchived();
    expect(archived.length).toBe(1);
    expect(archived[0]!.roomId).toBe('done');
  });

  it('文件系统层面清理归档，保留进行中', async () => {
    const store = new FileRoomStore(dir);

    for (let i = 0; i < 5; i++) {
      await store.save(
        makeSnapshot(`done-${i}`, {
          finished: true,
          savedAt: new Date(2020, 0, i + 1).toISOString(),
        }),
      );
    }
    await store.save(makeSnapshot('live-1', { finished: false }));
    await store.save(makeSnapshot('live-2', { finished: false }));

    const removed = await store.pruneArchived(2);
    expect(removed).toBe(3);

    const archive = await readdir(join(dir, 'archive'));
    const rooms = await readdir(join(dir, 'rooms'));

    expect(archive.length).toBe(2);
    expect(archive.sort()).toEqual(['done-3.json', 'done-4.json']);
    expect(rooms.sort()).toEqual(['live-1.json', 'live-2.json']);
  });

  it('remove 会同时清掉两个目录里的同名文件', async () => {
    const store = new FileRoomStore(dir);
    await store.save(makeSnapshot('x', { finished: false }));
    await store.remove('x');

    expect((await readdir(join(dir, 'rooms'))).length).toBe(0);
  });
});

describe('观战者上限', () => {
  it('默认上限 10 人', () => {
    const room = createRoom('r');
    for (let i = 0; i < 10; i++) {
      const r = joinAsSpectator(room, `spec-${i}`, '', 10);
      expect(r.ok, `第 ${i + 1} 个观战者应成功`).toBe(true);
    }

    const overflow = joinAsSpectator(room, 'spec-10', '', 10);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) {
      expect(overflow.reason).toContain('已满');
      expect(overflow.reason).toContain('10');
    }

    expect(roomSummary(room).spectatorCount).toBe(10);
  });

  it('上限为 0 表示不限', () => {
    const room = createRoom('r');
    for (let i = 0; i < 30; i++) {
      const r = joinAsSpectator(room, `spec-${i}`, '', 0);
      expect(r.ok).toBe(true);
    }
    expect(roomSummary(room).spectatorCount).toBe(30);
  });

  it('已在名册里重复加入：幂等成功，不占新名额', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'a', '', 1);
    joinAsSpectator(room, 'b', '', 1); // 满了

    // a 再次加入应当成功（不新增名额）
    const again = joinAsSpectator(room, 'a', '', 1);
    expect(again.ok).toBe(true);
    expect(roomSummary(room).spectatorCount).toBe(1);
  });

  it('名额满时不挤掉已在里面的人', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'first', '第一个', 1);
    joinAsSpectator(room, 'second', '第二个', 1);

    const ids = spectatorIds(room);
    expect(ids).toEqual(['first']);
  });

  it('有座位的人改当观战者时也受上限约束', () => {
    const room = createRoom('r');
    joinRoom(room, 'player');
    joinAsSpectator(room, 'filler', '', 1); // 占满 1 个名额

    const r = joinAsSpectator(room, 'player', '', 1);
    expect(r.ok).toBe(false);
    // 但座位**已经被让出**了吗？应该是没有 —— 拒绝时不该改变状态
    expect(room.seat1?.playerId).toBe('player');
  });

  it('拒绝后观战者名册不变', () => {
    const room = createRoom('r');
    joinAsSpectator(room, 'a', '', 1);
    const before = spectatorIds(room);

    joinAsSpectator(room, 'b', '', 1);
    expect(spectatorIds(room)).toEqual(before);
  });
});

describe('GameServer 观战上限接入', () => {
  /** 极简客户端 */
  class C {
    private readonly socket: WebSocket;
    readonly received: ServerMessage[] = [];
    closed = false;

    constructor(url: string) {
      this.socket = new WebSocket(url);
      this.socket.on('message', (raw) => {
        this.received.push(JSON.parse(raw.toString()) as ServerMessage);
      });
      this.socket.on('close', () => {
        this.closed = true;
      });
    }

    async ready(): Promise<void> {
      if (this.socket.readyState === WebSocket.OPEN) return;
      await new Promise<void>((r) => this.socket.on('open', () => r()));
    }

    send(msg: unknown): void {
      this.socket.send(encode(msg as never));
    }

    async waitFor(count: number, timeoutMs = 5000): Promise<void> {
      const start = Date.now();
      while (this.received.length < count) {
        if (Date.now() - start > timeoutMs) throw new Error('等待超时');
        await new Promise((r) => setTimeout(r, 20));
      }
    }

    close(): void {
      this.socket.close();
    }
  }

  it('第 11 个观战者被拒，并收到明确原因', async () => {
    const server = new GameServer(0);
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    const url = `ws://127.0.0.1:${port}`;

    // 两个玩家
    const p1 = new C(url);
    const p2 = new C(url);
    await p1.ready();
    await p2.ready();
    p1.send({ type: 'join', roomId: 'cap', playerId: 'p1' });
    p2.send({ type: 'join', roomId: 'cap', playerId: 'p2' });
    await p1.waitFor(1);
    await p2.waitFor(1);

    // 10 个观战者，全部成功
    const specs: C[] = [];
    for (let i = 0; i < 10; i++) {
      const c = new C(url);
      await c.ready();
      c.send({ type: 'join', roomId: 'cap', playerId: `spec-${i}`, spectator: true });
      await c.waitFor(1);
      specs.push(c);
    }
    expect(server.summary('cap')?.spectatorCount).toBe(10);

    // 第 11 个被拒
    const overflow = new C(url);
    await overflow.ready();
    overflow.send({ type: 'join', roomId: 'cap', playerId: 'spec-10', spectator: true });
    await overflow.waitFor(1);

    const err = overflow.received.find((m) => m.type === 'error');
    expect(err, '应当收到 error 消息').toBeDefined();
    if (err && err.type === 'error') {
      expect(err.message).toContain('已满');
    }

    // 名册仍是 10 个
    expect(server.summary('cap')?.spectatorCount).toBe(10);

    for (const c of specs) c.close();
    overflow.close();
    p1.close();
    p2.close();
    await server.close();
  });

  it('可配置上限为 2', async () => {
    const server = new GameServer(0, { maxSpectators: 2 });
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    const url = `ws://127.0.0.1:${port}`;

    const a = new C(url);
    const b = new C(url);
    const c3 = new C(url);
    await a.ready();
    await b.ready();
    await c3.ready();

    a.send({ type: 'join', roomId: 'cap2', playerId: 'a', spectator: true });
    b.send({ type: 'join', roomId: 'cap2', playerId: 'b', spectator: true });
    await a.waitFor(1);
    await b.waitFor(1);

    c3.send({ type: 'join', roomId: 'cap2', playerId: 'c', spectator: true });
    await c3.waitFor(1);

    const err = c3.received.find((m) => m.type === 'error');
    expect(err).toBeDefined();
    expect(server.summary('cap2')?.spectatorCount).toBe(2);

    a.close();
    b.close();
    c3.close();
    await server.close();
  });

  it('上限为 0 表示不限', async () => {
    const server = new GameServer(0, { maxSpectators: 0 });
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    const url = `ws://127.0.0.1:${port}`;

    const clients: C[] = [];
    for (let i = 0; i < 15; i++) {
      const c = new C(url);
      await c.ready();
      c.send({ type: 'join', roomId: 'cap3', playerId: `s-${i}`, spectator: true });
      await c.waitFor(1);
      clients.push(c);
    }
    expect(server.summary('cap3')?.spectatorCount).toBe(15);

    for (const c of clients) c.close();
    await server.close();
  });
});
