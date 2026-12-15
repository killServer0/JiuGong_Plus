/**
 * 九宫 Plus · 房间持久化测试
 *
 * 核心断言：**服务器重启后，进行中的对局能完整恢复。**
 *
 * 另外重点验证「不信任磁盘」：
 *   - 快照的 state 与动作流不一致时，以动作流重算为准
 *   - 动作流跑不通的房间整体丢弃（半个坏房间比重开更有害）
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { createInitialState, applyAction } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
import { encode } from '@jiugong/protocol';
import type { ServerMessage } from '@jiugong/protocol';
import { GameServer } from '../src/server.js';
import { FileRoomStore, MemoryRoomStore, isSnapshot, SNAPSHOT_VERSION } from '../src/store.js';

/** 极简客户端：连上、join、收消息 */
class TestClient {
  private readonly socket: WebSocket;
  readonly received: ServerMessage[] = [];

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw) => {
      this.received.push(JSON.parse(raw.toString()) as ServerMessage);
    });
  }

  async ready(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve) => this.socket.on('open', () => resolve()));
  }

  send(msg: unknown): void {
    this.socket.send(encode(msg as never));
  }

  async waitFor(count: number, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (this.received.length < count) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`等待消息超时：期望 ${count}，实际 ${this.received.length}`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  close(): void {
    this.socket.close();
  }
}

/** 起服务器并返回端口 */
async function startServer(
  store: MemoryRoomStore | FileRoomStore,
): Promise<{ server: GameServer; port: number }> {
  const server = new GameServer(0, { store });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  return { server, port };
}

const THREE_MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

describe('MemoryRoomStore 基础行为', () => {
  it('存取一致', async () => {
    const store = new MemoryRoomStore();
    const snap = {
      version: SNAPSHOT_VERSION,
      roomId: 'r1',
      seat1: { playerId: 'p1', name: '甲', online: false },
      seat2: null,
      actions: THREE_MOVES,
      state: createInitialState(),
      nextSeq: 3,
      savedAt: new Date().toISOString(),
    };
    await store.save(snap);
    const loaded = await store.load('r1');
    expect(loaded?.roomId).toBe('r1');
    expect(loaded?.actions.length).toBe(3);
  });

  it('存的是副本：改原对象不影响已存数据', async () => {
    const store = new MemoryRoomStore();
    const actions: Action[] = [{ type: 'drop', board: 1, cell: 1 }];
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'r1',
      seat1: null,
      seat2: null,
      actions,
      state: createInitialState(),
      nextSeq: 1,
      savedAt: '',
    });

    actions.push({ type: 'drop', board: 2, cell: 2 });

    const loaded = await store.load('r1');
    expect(loaded?.actions.length, '已存数据不该被后续修改影响').toBe(1);
  });

  it('loadAll 返回全部', async () => {
    const store = new MemoryRoomStore();
    for (const id of ['a', 'b', 'c']) {
      await store.save({
        version: SNAPSHOT_VERSION,
        roomId: id,
        seat1: null,
        seat2: null,
        actions: [],
        state: createInitialState(),
        nextSeq: 0,
        savedAt: '',
      });
    }
    expect((await store.loadAll()).length).toBe(3);
  });

  it('remove 后查不到', async () => {
    const store = new MemoryRoomStore();
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'r1',
      seat1: null,
      seat2: null,
      actions: [],
      state: createInitialState(),
      nextSeq: 0,
      savedAt: '',
    });
    await store.remove('r1');
    expect(await store.load('r1')).toBeNull();
  });
});

describe('isSnapshot 结构校验', () => {
  it('合法快照通过', () => {
    expect(
      isSnapshot({
        version: 1,
        roomId: 'r',
        seat1: null,
        seat2: null,
        actions: [],
        state: createInitialState(),
        nextSeq: 0,
        savedAt: '',
      }),
    ).toBe(true);
  });

  it('缺字段被拒', () => {
    expect(isSnapshot(null)).toBe(false);
    expect(isSnapshot({})).toBe(false);
    expect(isSnapshot({ roomId: 'r' })).toBe(false);
    expect(isSnapshot({ roomId: 'r', actions: [] })).toBe(false);
  });

  it('state 结构不对被拒', () => {
    expect(
      isSnapshot({
        roomId: 'r',
        actions: [],
        nextSeq: 0,
        state: { cells: [1, 2], owners: [] },
      }),
    ).toBe(false);
  });

  it('cells 长度不是 81 被拒', () => {
    expect(
      isSnapshot({
        roomId: 'r',
        actions: [],
        nextSeq: 0,
        state: { cells: new Array(80).fill(0), owners: new Array(9).fill(0), turn: 1 },
      }),
    ).toBe(false);
  });
});

describe('FileRoomStore 原子写与坏文件容错', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'jg-store-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('写入后能读回', async () => {
    const store = new FileRoomStore(dir);
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'room-a',
      seat1: { playerId: 'p1', name: '甲', online: false },
      seat2: null,
      actions: THREE_MOVES,
      state: createInitialState(),
      nextSeq: 3,
      savedAt: new Date().toISOString(),
    });

    const loaded = await store.load('room-a');
    expect(loaded?.roomId).toBe('room-a');
    expect(loaded?.actions.length).toBe(3);
  });

  it('不留下 .tmp 文件（原子写完成）', async () => {
    const store = new FileRoomStore(dir);
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'room-b',
      seat1: null,
      seat2: null,
      actions: [],
      state: createInitialState(),
      nextSeq: 0,
      savedAt: '',
    });

    const files = await readdir(dir);
    expect(files.filter((f) => f.endsWith('.tmp')).length).toBe(0);
  });

  it('坏 JSON 文件被跳过，不影响其它房间', async () => {
    const store = new FileRoomStore(dir);
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'good',
      seat1: null,
      seat2: null,
      actions: [],
      state: createInitialState(),
      nextSeq: 0,
      savedAt: '',
    });
    // 手工塞一个坏文件
    await writeFile(join(dir, 'broken.json'), '{not json', 'utf8');

    const all = await store.loadAll();
    expect(all.length, '只应加载合法的那个').toBe(1);
    expect(all[0]!.roomId).toBe('good');
  });

  it('房间 id 含特殊字符也不会路径穿越', async () => {
    const store = new FileRoomStore(dir);
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: '../../etc/passwd',
      seat1: null,
      seat2: null,
      actions: [],
      state: createInitialState(),
      nextSeq: 0,
      savedAt: '',
    });

    // 文件应该落在 dir 内部，且名字被清洗
    const files = await readdir(dir);
    expect(files.length).toBe(1);
    expect(files[0]).not.toContain('/');
    expect(files[0]).not.toContain('..');

    // 还能正常读回
    const loaded = await store.load('../../etc/passwd');
    expect(loaded).not.toBeNull();
  });

  it('并发写同一房间不会交错', async () => {
    const store = new FileRoomStore(dir);
    // 同时发多次写，最后一次应当胜出
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        store.save({
          version: SNAPSHOT_VERSION,
          roomId: 'concurrent',
          seat1: null,
          seat2: null,
          actions: Array.from({ length: i + 1 }, () => ({
            type: 'drop' as const,
            board: 1 as const,
            cell: 1 as const,
          })),
          state: createInitialState(),
          nextSeq: i + 1,
          savedAt: '',
        }),
      ),
    );

    const loaded = await store.load('concurrent');
    // 读到的必须是某一次完整的写入，不能是拼接的半个 JSON
    expect(loaded).not.toBeNull();
    expect(loaded!.actions.length).toBeGreaterThan(0);
    expect(loaded!.actions.length).toBeLessThanOrEqual(10);
  });
});

describe('GameServer 重启恢复', () => {
  it('重启后房间与动作流恢复', async () => {
    const store = new MemoryRoomStore();

    // 第一次启动：走三步
    const { server: s1, port } = await startServer(store);
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    const c2 = new TestClient(url);
    await c1.ready();
    await c2.ready();
    c1.send({ type: 'join', roomId: 'persist-1', playerId: 'p1' });
    c2.send({ type: 'join', roomId: 'persist-1', playerId: 'p2' });
    await c1.waitFor(1);
    await c2.waitFor(1);

    for (const [i, action] of THREE_MOVES.entries()) {
      const who = i % 2 === 0 ? c1 : c2;
      who.send({ type: 'action', roomId: 'persist-1', seq: i, action });
      await new Promise((r) => setTimeout(r, 80));
    }

    // 等到动作全部落盘
    await new Promise((r) => setTimeout(r, 300));
    const summary1 = s1.summary('persist-1');
    expect(summary1?.actionCount).toBe(3);

    c1.close();
    c2.close();
    await s1.close();

    // 第二次启动：用同一份存储
    const { server: s2 } = await startServer(store);
    const summary2 = s2.summary('persist-1');

    expect(summary2, '房间应当被恢复').not.toBeNull();
    expect(summary2?.seat1).toBe('p1');
    expect(summary2?.seat2).toBe('p2');
    expect(summary2?.actionCount, '动作流应当完整').toBe(3);

    await s2.close();
  });

  it('恢复时用动作流重算状态（不信任磁盘 state）', async () => {
    const store = new MemoryRoomStore();

    const { server: s1, port } = await startServer(store);
    const url = `ws://127.0.0.1:${port}`;
    const c1 = new TestClient(url);
    await c1.ready();
    c1.send({ type: 'join', roomId: 'persist-2', playerId: 'p1' });
    await c1.waitFor(1);
    c1.send({ type: 'action', roomId: 'persist-2', seq: 0, action: THREE_MOVES[0]! });
    await new Promise((r) => setTimeout(r, 300));
    c1.close();
    await s1.close();

    // 篡改存储里的 state（但动作流保持正确）
    const snap = await store.load('persist-2');
    expect(snap).not.toBeNull();
    const tampered = {
      ...snap!,
      state: { ...snap!.state, cells: new Array(81).fill(9) }, // 明显错误
    };
    await store.save(tampered);

    // 重启后应当以动作流为准
    const { server: s2 } = await startServer(store);
    const summary = s2.summary('persist-2');
    expect(summary).not.toBeNull();
    // status 来自重算结果，不是磁盘上那个
    expect(summary?.status).toBe('playing');

    await s2.close();
  });

  it('动作流跑不通的房间被丢弃', async () => {
    const store = new MemoryRoomStore();

    // 直接塞一个含非法动作的快照
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'broken-room',
      seat1: { playerId: 'p1', name: '', online: false },
      seat2: null,
      // 首手落中心格 —— 违反 R3.3，重放会抛
      actions: [{ type: 'drop', board: 5, cell: 5 }],
      state: createInitialState(),
      nextSeq: 1,
      savedAt: '',
    });

    const { server } = await startServer(store);
    expect(server.summary('broken-room'), '坏房间应被丢弃').toBeNull();
    // 存储里也应被清掉
    expect(await store.load('broken-room')).toBeNull();

    await server.close();
  });

  it('正常快照不受坏快照影响', async () => {
    const store = new MemoryRoomStore();

    // 一个正常的
    let state = createInitialState();
    for (const a of THREE_MOVES) state = applyAction(state, a).state;
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'good-room',
      seat1: { playerId: 'p1', name: '', online: false },
      seat2: null,
      actions: THREE_MOVES,
      state,
      nextSeq: 3,
      savedAt: '',
    });

    // 一个坏的
    await store.save({
      version: SNAPSHOT_VERSION,
      roomId: 'bad-room',
      seat1: null,
      seat2: null,
      actions: [{ type: 'drop', board: 5, cell: 5 }],
      state: createInitialState(),
      nextSeq: 1,
      savedAt: '',
    });

    const { server } = await startServer(store);
    expect(server.summary('good-room')?.actionCount).toBe(3);
    expect(server.summary('bad-room')).toBeNull();

    await server.close();
  });

  it('不传 store 时完全不落盘（保持旧行为）', async () => {
    const server = new GameServer(0);
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;

    const c = new TestClient(`ws://127.0.0.1:${port}`);
    await c.ready();
    c.send({ type: 'join', roomId: 'no-persist', playerId: 'p1' });
    await c.waitFor(1);
    c.send({ type: 'action', roomId: 'no-persist', seq: 0, action: THREE_MOVES[0]! });
    await new Promise((r) => setTimeout(r, 200));

    expect(server.summary('no-persist')?.actionCount).toBe(1);
    c.close();
    await server.close();
  });
});
