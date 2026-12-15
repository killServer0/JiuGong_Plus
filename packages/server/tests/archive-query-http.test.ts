/**
 * 九宫 Plus · 归档 HTTP —— 分页 / 筛选 / 删除
 *
 * 与 `query.test.ts` 的分工：
 *   - query.test.ts 测纯函数的边界
 *   - 这里测「参数从 URL 进来、结果从 HTTP 出去」的完整链路
 */

import { describe, expect, it } from 'vitest';
import { createInitialState, applyAction } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
import { GameServer } from '../src/server.js';
import { MemoryRoomStore, SNAPSHOT_VERSION, type RoomSnapshot } from '../src/store.js';

const MOVES: Action[] = [
  { type: 'drop', board: 1, cell: 1 },
  { type: 'drop', board: 1, cell: 2 },
  { type: 'drop', board: 2, cell: 1 },
];

async function startServer(
  store: MemoryRoomStore,
): Promise<{ server: GameServer; base: string }> {
  const server = new GameServer(0, { store });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  return { server, base: `http://127.0.0.1:${port}` };
}

function snap(
  roomId: string,
  over: Partial<{
    savedAt: string;
    seat1: string;
    seat2: string;
    moves: Action[];
    finished: boolean;
  }> = {},
): RoomSnapshot {
  const moves = over.moves ?? MOVES;
  let state = createInitialState();
  for (const a of moves) state = applyAction(state, a).state;

  return {
    version: SNAPSHOT_VERSION,
    roomId,
    seat1: { playerId: 'p1', name: over.seat1 ?? '甲', online: false },
    seat2: { playerId: 'p2', name: over.seat2 ?? '乙', online: false },
    actions: moves,
    state,
    nextSeq: moves.length,
    savedAt: over.savedAt ?? new Date().toISOString(),
    finished: over.finished ?? true,
  };
}

describe('GET /archive 分页', () => {
  it('offset + limit 正确切片', async () => {
    const store = new MemoryRoomStore();
    for (let i = 0; i < 10; i++) {
      await store.save(
        snap(`g-${String(i).padStart(2, '0')}`, {
          savedAt: new Date(2024, 0, i + 1).toISOString(),
        }),
      );
    }

    const { server, base } = await startServer(store);

    const p1 = (await (await fetch(`${base}/archive?limit=3&offset=0`)).json()) as {
      archives: { roomId: string }[];
      total: number;
      hasMore: boolean;
      offset: number;
    };
    expect(p1.archives.map((a) => a.roomId)).toEqual(['g-09', 'g-08', 'g-07']);
    expect(p1.total).toBe(10);
    expect(p1.hasMore).toBe(true);
    expect(p1.offset).toBe(0);

    const p2 = (await (await fetch(`${base}/archive?limit=3&offset=3`)).json()) as {
      archives: { roomId: string }[];
      hasMore: boolean;
    };
    expect(p2.archives.map((a) => a.roomId)).toEqual(['g-06', 'g-05', 'g-04']);
    expect(p2.hasMore).toBe(true);

    const pLast = (await (await fetch(`${base}/archive?limit=3&offset=9`)).json()) as {
      archives: unknown[];
      hasMore: boolean;
    };
    expect(pLast.archives.length).toBe(1);
    expect(pLast.hasMore).toBe(false);

    await server.close();
  });

  it('total 是筛选后的总数，不受 limit 影响', async () => {
    const store = new MemoryRoomStore();
    for (let i = 0; i < 5; i++) await store.save(snap(`g-${i}`));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?limit=2`)).json()) as {
      total: number;
      archives: unknown[];
    };
    expect(body.total).toBe(5);
    expect(body.archives.length).toBe(2);

    await server.close();
  });
});

describe('GET /archive 筛选', () => {
  it('按玩家名', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('a', { seat1: '小明', seat2: '小红' }));
    await store.save(snap('b', { seat1: '张三', seat2: '李四' }));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?player=小明`)).json()) as {
      archives: { roomId: string }[];
      total: number;
    };

    expect(body.total).toBe(1);
    expect(body.archives[0]!.roomId).toBe('a');

    await server.close();
  });

  it('玩家名匹配座位 2', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('a', { seat1: '小明', seat2: '小红' }));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?player=小红`)).json()) as {
      total: number;
    };
    expect(body.total).toBe(1);

    await server.close();
  });

  it('没有匹配时 total 为 0', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('a'));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?player=不存在的人`)).json()) as {
      total: number;
      archives: unknown[];
    };
    expect(body.total).toBe(0);
    expect(body.archives).toEqual([]);

    await server.close();
  });

  it('按步数范围', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('short', { moves: MOVES.slice(0, 1) }));
    await store.save(snap('full', { moves: MOVES }));

    const { server, base } = await startServer(store);
    const body = (await (await fetch(`${base}/archive?minMoves=3`)).json()) as {
      archives: { roomId: string }[];
      total: number;
    };
    expect(body.total).toBe(1);
    expect(body.archives[0]!.roomId).toBe('full');

    await server.close();
  });

  it('按时间范围', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('old', { savedAt: '2023-01-01T00:00:00Z' }));
    await store.save(snap('new', { savedAt: '2024-06-01T00:00:00Z' }));

    const { server, base } = await startServer(store);
    const body = (await (
      await fetch(`${base}/archive?from=2024-01-01T00:00:00Z`)
    ).json()) as { archives: { roomId: string }[]; total: number };

    expect(body.total).toBe(1);
    expect(body.archives[0]!.roomId).toBe('new');

    await server.close();
  });

  it('非法筛选参数被忽略，不报错', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('a'));

    const { server, base } = await startServer(store);
    const res = await fetch(`${base}/archive?minMoves=abc&result=weird&from=not-a-date`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { total: number };
    expect(body.total).toBe(1);

    await server.close();
  });
});

describe('GET /archive 排序', () => {
  it('按步数排序', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('three', { moves: MOVES }));
    await store.save(snap('one', { moves: MOVES.slice(0, 1) }));

    const { server, base } = await startServer(store);

    const asc = (await (await fetch(`${base}/archive?sort=moveCount&order=asc`)).json()) as {
      archives: { roomId: string; moveCount: number }[];
    };
    expect(asc.archives.map((a) => a.moveCount)).toEqual([1, 3]);

    const desc = (await (await fetch(`${base}/archive?sort=moveCount&order=desc`)).json()) as {
      archives: { moveCount: number }[];
    };
    expect(desc.archives.map((a) => a.moveCount)).toEqual([3, 1]);

    await server.close();
  });
});

describe('DELETE /archive/:roomId', () => {
  it('删除归档后列表减少', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('to-delete'));
    await store.save(snap('keep'));

    const { server, base } = await startServer(store);

    const before = (await (await fetch(`${base}/archive`)).json()) as { total: number };
    expect(before.total).toBe(2);

    const del = await fetch(`${base}/archive/to-delete`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    const delBody = (await del.json()) as { ok: boolean; deleted: string };
    expect(delBody.ok).toBe(true);
    expect(delBody.deleted).toBe('to-delete');

    const after = (await (await fetch(`${base}/archive`)).json()) as {
      total: number;
      archives: { roomId: string }[];
    };
    expect(after.total).toBe(1);
    expect(after.archives[0]!.roomId).toBe('keep');

    await server.close();
  });

  it('删完再删返回 404', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('once'));

    const { server, base } = await startServer(store);

    expect((await fetch(`${base}/archive/once`, { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(`${base}/archive/once`, { method: 'DELETE' })).status).toBe(404);

    await server.close();
  });

  it('**进行中的对局不能删**（返回 409）', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('live', { finished: false }));

    const { server, base } = await startServer(store);

    const res = await fetch(`${base}/archive/live`, { method: 'DELETE' });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toContain('进行中');

    // 存档仍在
    expect((await (await fetch(`${base}/archive/live`)).json()) as { ok: boolean }).toHaveProperty(
      'ok',
    );

    await server.close();
  });

  it('不存在的房间返回 404', async () => {
    const store = new MemoryRoomStore();
    const { server, base } = await startServer(store);

    const res = await fetch(`${base}/archive/nope`, { method: 'DELETE' });
    expect(res.status).toBe(404);

    await server.close();
  });

  it('未启用持久化时返回 404', async () => {
    const server = new GameServer(0);
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;

    const res = await fetch(`http://127.0.0.1:${port}/archive/x`, { method: 'DELETE' });
    expect(res.status).toBe(404);

    await server.close();
  });

  it('不支持的方法返回 405', async () => {
    const store = new MemoryRoomStore();
    await store.save(snap('x'));

    const { server, base } = await startServer(store);
    const res = await fetch(`${base}/archive/x`, { method: 'PUT' });
    expect(res.status).toBe(405);

    await server.close();
  });

  it('OPTIONS 预检返回 204 且带 CORS 头', async () => {
    const store = new MemoryRoomStore();
    const { server, base } = await startServer(store);

    const res = await fetch(`${base}/archive/x`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toContain('DELETE');

    await server.close();
  });
});
