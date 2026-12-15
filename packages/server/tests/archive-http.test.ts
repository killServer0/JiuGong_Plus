/**
 * 九宫 Plus · 归档 HTTP 接口
 *
 * 三个接口：
 *   GET /health            健康检查
 *   GET /archive           归档列表（摘要，不含动作流）
 *   GET /archive/:roomId   单场归档（完整存档，可直接导入客户端回放）
 *
 * 重点验证：
 *   - 列表不返回动作流（否则响应会膨胀到几百 KB）
 *   - 单场返回的 save 能被客户端的 importSave 直接接受
 *   - 不存在的房间返回 404
 *   - 未启用持久化时优雅降级
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyAction,
  createInitialState,
  parseSave,
  replayToFinal,
} from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
import { GameServer } from '../src/server.js';
import {
  FileRoomStore,
  MemoryRoomStore,
  SNAPSHOT_VERSION,
  summarize,
  type RoomSnapshot,
} from '../src/store.js';

/** 起服务器并返回 base url */
async function startServer(
  store?: MemoryRoomStore | FileRoomStore,
): Promise<{ server: GameServer; base: string }> {
  const server = new GameServer(0, store ? { store } : {});
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  return { server, base: `http://127.0.0.1:${port}` };
}

/** 构造一个已结束的对局快照 */
function finishedSnapshot(roomId: string, moves: Action[]): RoomSnapshot {
  let state = createInitialState();
  for (const a of moves) state = applyAction(state, a).state;
  return {
    version: SNAPSHOT_VERSION,
    roomId,
    seat1: { playerId: 'p1', name: '甲', online: false },
    seat2: { playerId: 'p2', name: '乙', online: false },
    actions: moves,
    state,
    nextSeq: moves.length,
    savedAt: new Date().toISOString(),
    finished: true,
  };
}

const THREE_MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

describe('summarize 摘要生成', () => {
  it('提取座位名与步数', () => {
    const s = summarize(finishedSnapshot('r', THREE_MOVES));
    expect(s.roomId).toBe('r');
    expect(s.seat1).toBe('甲');
    expect(s.seat2).toBe('乙');
    expect(s.moveCount).toBe(3);
  });

  it('没有名字时回退到 id', () => {
    const snap = finishedSnapshot('r', THREE_MOVES);
    const s = summarize({
      ...snap,
      seat1: { playerId: 'anon', name: '', online: false },
    });
    expect(s.seat1).toBe('anon');
  });

  it('没有座位时为 null', () => {
    const s = summarize({ ...finishedSnapshot('r', []), seat1: null, seat2: null });
    expect(s.seat1).toBeNull();
    expect(s.seat2).toBeNull();
  });

  it('进行中的对局 winner 为 null', () => {
    const snap = finishedSnapshot('r', THREE_MOVES);
    const s = summarize({ ...snap, finished: false });
    expect(s.status).toBe('playing');
    expect(s.winner).toBeNull();
  });
});

describe('GET /health', () => {
  it('返回运行状态与两个上限', async () => {
    const store = new MemoryRoomStore();
    const { server, base } = await startServer(store);

    const res = await fetch(`${base}/health`);
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(200);
    expect(body['ok']).toBe(true);
    expect(body['persistent']).toBe(true);
    expect(body['maxSpectators']).toBe(10);
    expect(body['maxArchived']).toBe(50);

    await server.close();
  });

  it('未持久化时 persistent 为 false', async () => {
    const { server, base } = await startServer();
    const body = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>;
    expect(body['persistent']).toBe(false);
    await server.close();
  });
});

describe('GET /archive 列表', () => {
  it('返回摘要，**不含动作流**', async () => {
    const store = new MemoryRoomStore();
    await store.save(finishedSnapshot('game-1', THREE_MOVES));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive`)).json()) as {
      ok: boolean;
      total: number;
      archives: Record<string, unknown>[];
    };

    expect(body.ok).toBe(true);
    expect(body.total).toBe(1);
    expect(body.archives.length).toBe(1);

    const item = body.archives[0]!;
    expect(item['roomId']).toBe('game-1');
    expect(item['moveCount']).toBe(3);
    // 关键：列表不该带动作流（否则 50 场会很臃肿）
    expect(item).not.toHaveProperty('actions');
    expect(item).not.toHaveProperty('state');

    await server.close();
  });

  it('进行中的对局不出现在归档列表里', async () => {
    const store = new MemoryRoomStore();
    await store.save(finishedSnapshot('done', THREE_MOVES));
    await store.save({ ...finishedSnapshot('live', THREE_MOVES), finished: false });

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive`)).json()) as {
      archives: { roomId: string }[];
    };

    expect(body.archives.length).toBe(1);
    expect(body.archives[0]!.roomId).toBe('done');

    await server.close();
  });

  it('按时间倒序（最新在前）', async () => {
    const store = new MemoryRoomStore();
    await store.save({
      ...finishedSnapshot('old', []),
      savedAt: '2020-01-01T00:00:00Z',
    });
    await store.save({
      ...finishedSnapshot('new', []),
      savedAt: '2023-01-01T00:00:00Z',
    });

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive`)).json()) as {
      archives: { roomId: string }[];
    };

    expect(body.archives.map((a) => a.roomId)).toEqual(['new', 'old']);

    await server.close();
  });

  it('limit 参数生效', async () => {
    const store = new MemoryRoomStore();
    for (let i = 0; i < 10; i++) {
      await store.save({
        ...finishedSnapshot(`g-${i}`, []),
        savedAt: new Date(2020, 0, i + 1).toISOString(),
      });
    }

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?limit=3`)).json()) as {
      total: number;
      archives: unknown[];
    };

    expect(body.total, 'total 是总数，不受 limit 影响').toBe(10);
    expect(body.archives.length).toBe(3);

    await server.close();
  });

  it('limit 超过 200 被封顶', async () => {
    const store = new MemoryRoomStore();
    for (let i = 0; i < 250; i++) {
      await store.save({ ...finishedSnapshot(`g-${i}`, []), savedAt: new Date(2020, 0, 1).toISOString() });
    }

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?limit=9999`)).json()) as {
      archives: unknown[];
    };
    expect(body.archives.length).toBeLessThanOrEqual(200);

    await server.close();
  });

  it('未启用持久化时返回空列表而不是报错', async () => {
    const { server, base } = await startServer();
    const res = await fetch(`${base}/archive`);
    const body = (await res.json()) as { ok: boolean; persistent: boolean; archives: unknown[] };

    expect(res.status).toBe(200);
    expect(body.persistent).toBe(false);
    expect(body.archives).toEqual([]);

    await server.close();
  });
});

describe('GET /archive/:roomId 单场', () => {
  it('返回的 save 能被内核 parseSave 直接接受', async () => {
    const store = new MemoryRoomStore();
    await store.save(finishedSnapshot('game-x', THREE_MOVES));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive/game-x`)).json()) as {
      ok: boolean;
      save: unknown;
    };

    expect(body.ok).toBe(true);

    // 这是关键：服务端产出的存档必须能被客户端直接导入
    const parsed = parseSave(JSON.stringify(body.save));
    expect(parsed.ok, `存档应可导入：${parsed.ok ? '' : parsed.reason}`).toBe(true);
    if (parsed.ok) {
      expect(parsed.save.actions.length).toBe(3);
      // 重放结果应与磁盘上的状态一致
      const replayed = replayToFinal(createInitialState(), parsed.save.actions);
      expect(replayed.status).toBe('playing');
    }

    await server.close();
  });

  it('包含座位名与归档标记', async () => {
    const store = new MemoryRoomStore();
    await store.save(finishedSnapshot('g', THREE_MOVES));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive/g`)).json()) as {
      seat1: string;
      seat2: string;
      finished: boolean;
      save: { meta: { note: string; playerA: string } };
    };

    expect(body.seat1).toBe('甲');
    expect(body.seat2).toBe('乙');
    expect(body.finished).toBe(true);
    expect(body.save.meta.note).toContain('归档');
    expect(body.save.meta.playerA).toBe('甲');

    await server.close();
  });

  it('不存在的房间返回 404', async () => {
    const store = new MemoryRoomStore();
    const { server, base } = await startServer(store);

    const res = await fetch(`${base}/archive/nope`);
    expect(res.status).toBe(404);

    await server.close();
  });

  it('roomId 含 URL 特殊字符也能取到', async () => {
    const store = new MemoryRoomStore();
    await store.save(finishedSnapshot('房间 一', THREE_MOVES));

    const { server, base } = await startServer(store);
    const res = await fetch(`${base}/archive/${encodeURIComponent('房间 一')}`);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { roomId: string };
    expect(body.roomId).toBe('房间 一');

    await server.close();
  });

  it('未启用持久化时返回 404 并说明原因', async () => {
    const { server, base } = await startServer();
    const res = await fetch(`${base}/archive/anything`);
    const body = (await res.json()) as { reason: string };

    expect(res.status).toBe(404);
    expect(body.reason).toContain('持久化');

    await server.close();
  });

  it('未知路径返回 404', async () => {
    const { server, base } = await startServer(new MemoryRoomStore());
    const res = await fetch(`${base}/whatever`);
    expect(res.status).toBe(404);
    await server.close();
  });
});

describe('归档接口与 FileRoomStore 联动', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'jg-http-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('从真实文件读取归档', async () => {
    const store = new FileRoomStore(dir);
    await store.save(finishedSnapshot('disk-game', THREE_MOVES));

    const { server, base } = await startServer(store);

    const list = (await (await fetch(`${base}/archive`)).json()) as {
      archives: { roomId: string; moveCount: number }[];
    };
    expect(list.archives.length).toBe(1);
    expect(list.archives[0]!.moveCount).toBe(3);

    const one = (await (await fetch(`${base}/archive/disk-game`)).json()) as { ok: boolean };
    expect(one.ok).toBe(true);

    await server.close();
  });
});
