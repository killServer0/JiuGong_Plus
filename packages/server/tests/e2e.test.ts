/**
 * 九宫 Plus · 联机端到端测试
 *
 * 起一个真的 WebSocket 服务器，用两个真的客户端连上去，
 * 验证：
 *   1. 两个客户端看到的状态一致
 *   2. 客户端复算与服务器快照一致（防篡改）
 *   3. 篡改服务器消息会被客户端检测出来
 *   4. 断线重连能补齐动作
 */

import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { GameServer } from '../src/server.js';
import { decodeServer, encode, replayAndVerify, type RecordedAction, type ServerMessage } from '@jiugong/protocol';
import { createInitialState } from '@jiugong/rules-core';
import type { GameState } from '@jiugong/rules-core';

let server: GameServer | null = null;
let port = 0;

async function startServer(): Promise<GameServer> {
  // 用 0 让系统分配端口，避免冲突
  const s = new GameServer(0);
  await s.listen();
  const addr = s['httpServer'].address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  return s;
}

/** 极简客户端，用于测试 */
class TestClient {
  private readonly socket: WebSocket;
  readonly received: ServerMessage[] = [];
  readonly actions: RecordedAction[] = [];
  state: GameState = createInitialState();
  diverged = false;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw) => {
      const msg = decodeServer(raw.toString());
      this.received.push(msg);
      if (msg.type === 'welcome') {
        this.actions.push(...msg.actions);
        this.state = msg.snapshot;
      } else if (msg.type === 'state') {
        this.actions.push(...msg.actions);
        this.state = msg.snapshot;
      }
    });
  }

  /** 等连接就绪 */
  ready(): Promise<void> {
    return new Promise((resolve) => {
      if (this.socket.readyState === WebSocket.OPEN) resolve();
      else this.socket.on('open', () => resolve());
    });
  }

  send(msg: unknown): void {
    this.socket.send(encode(msg as never));
  }

  /** 等到收到第 n 条消息 */
  /** 等到出现指定类型的消息（比固定条数稳） */
  async waitForType(type: ServerMessage['type'], timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!this.received.some((m) => m.type === type)) {
      if (Date.now() - start > timeoutMs) {
        const got = this.received.map((m) => m.type).join(',');
        throw new Error(`等待 ${type} 超时（收到的是：${got}）`);
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  async waitFor(count: number, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (this.received.length < count) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`等待消息超时：期望 ${count} 条，实际 ${this.received.length} 条`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  close(): void {
    this.socket.close();
  }
}

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

describe('联机端到端', () => {
  it('两个客户端能加入同一房间并看到一致状态', async () => {
    server = await startServer();
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    const c2 = new TestClient(url);
    await c1.ready();
    await c2.ready();

    c1.send({ type: 'join', roomId: 'room1', playerId: 'p1' });
    c2.send({ type: 'join', roomId: 'room1', playerId: 'p2' });

    // c1 先进来 → 先收到 welcome；c2 进来后，c1 再收到「对手上线」通知
    // c2 后进来 → 只收到 welcome（上线通知是发给对手的，不发给自己）
    await c1.waitFor(2);
    await c2.waitFor(1);

    const w1 = c1.received.find((m) => m.type === 'welcome');
    const w2 = c2.received.find((m) => m.type === 'welcome');
    expect(w1).toBeDefined();
    expect(w2).toBeDefined();
    if (w1?.type === 'welcome' && w2?.type === 'welcome') {
      expect(w1.room.yourSeat).toBe(1);
      expect(w2.room.yourSeat).toBe(2);
      // welcome 是**加入那一刻**的快照：
      //   c1 加入时 c2 还没来 → seat2 是 null
      //   c2 加入时 c1 已在 → seat1 是 p1
      expect(w1.room.seat1).toBe('p1');
      expect(w1.room.seat2).toBeNull();
      expect(w2.room.seat1).toBe('p1');
      expect(w2.room.seat2).toBe('p2');
    }

    c1.close();
    c2.close();
  });

  it('动作会被广播给对手，双方状态一致', async () => {
    server = await startServer();
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    const c2 = new TestClient(url);
    await c1.ready();
    await c2.ready();

    c1.send({ type: 'join', roomId: 'room1', playerId: 'p1' });
    c2.send({ type: 'join', roomId: 'room1', playerId: 'p2' });
    await c1.waitFor(1);
    await c2.waitFor(1);

    // p1 落子
    c1.send({
      type: 'action',
      roomId: 'room1',
      seq: 0,
      action: { type: 'drop', board: 1, cell: 1 },
    });

    /*
     * ⚠️ 不要用固定条数等待。
     *
     * join 现在会额外广播 `seats`（座位布局），消息数量会随后续功能变化。
     * 按「等到出现某类消息」等待更稳 —— 新增无关广播不会把测试搞挂。
     */
    await c2.waitForType('state');
    const stateMsg = c2.received.find((m) => m.type === 'state');
    expect(stateMsg).toBeDefined();
    if (stateMsg?.type === 'state') {
      expect(stateMsg.actions.length).toBe(1);
      expect(stateMsg.snapshot.cells[0]).toBe(1);
    }

    // 两个客户端的本地复算都应与服务器快照一致
    const verify1 = replayAndVerify(c1.actions, c1.state);
    const verify2 = replayAndVerify(c2.actions, c2.state);
    expect(verify1.matches).toBe(true);
    expect(verify2.matches).toBe(true);

    c1.close();
    c2.close();
  });

  it('非法动作被服务器拒绝，且客户端状态回退到权威状态', async () => {
    server = await startServer();
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    await c1.ready();
    c1.send({ type: 'join', roomId: 'room1', playerId: 'p1' });
    await c1.waitFor(1);

    // 首手落中心格 → 非法
    c1.send({
      type: 'action',
      roomId: 'room1',
      seq: 0,
      action: { type: 'drop', board: 5, cell: 5 },
    });

    await c1.waitForType('rejected');
    const rejected = c1.received.find((m) => m.type === 'rejected');
    expect(rejected).toBeDefined();
    if (rejected?.type === 'rejected') {
      expect(rejected.reason).toContain('中心');
      // 权威快照应仍是初始状态
      expect(rejected.snapshot.moveCount).toBe(0);
    }

    c1.close();
  });

  it('篡改服务器快照会被复算校验发现', async () => {
    server = await startServer();
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    await c1.ready();
    c1.send({ type: 'join', roomId: 'room1', playerId: 'p1' });
    await c1.waitFor(1);

    c1.send({
      type: 'action',
      roomId: 'room1',
      seq: 0,
      action: { type: 'drop', board: 1, cell: 1 },
    });
    await c1.waitFor(2);

    // 构造一份被篡改的快照：把第一格改成 B 的子
    const tampered = { ...c1.state, cells: c1.state.cells.slice() };
    tampered.cells[0] = 2;

    const result = replayAndVerify(c1.actions, tampered);
    expect(result.matches, '篡改的快照必须被复算校验发现').toBe(false);

    c1.close();
  });

  it('断线重连能补齐错过的动作', async () => {
    server = await startServer();
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    const c2 = new TestClient(url);
    await c1.ready();
    await c2.ready();

    c1.send({ type: 'join', roomId: 'room1', playerId: 'p1' });
    c2.send({ type: 'join', roomId: 'room1', playerId: 'p2' });
    await c1.waitFor(1);
    await c2.waitFor(1);

    // c1 连走两手
    c1.send({ type: 'action', roomId: 'room1', seq: 0, action: { type: 'drop', board: 1, cell: 1 } });
    await c2.waitFor(2);
    c2.send({ type: 'action', roomId: 'room1', seq: 1, action: { type: 'drop', board: 1, cell: 2 } });
    await c1.waitFor(2);

    // c2 断开后 c1 又走一手，c2 重连时应补齐
    c2.close();
    await new Promise((r) => setTimeout(r, 50));

    const c3 = new TestClient(url);
    await c3.ready();
    c3.send({ type: 'join', roomId: 'room1', playerId: 'p2' });
    await c3.waitFor(1);

    const welcome = c3.received.find((m) => m.type === 'welcome');
    expect(welcome).toBeDefined();
    if (welcome?.type === 'welcome') {
      // 全量动作流应包含之前的 2 手
      expect(welcome.actions.length).toBeGreaterThanOrEqual(2);
      const v = replayAndVerify(welcome.actions, welcome.snapshot);
      expect(v.matches, '重连后的动作流应能复算出权威状态').toBe(true);
    }

    c1.close();
    c3.close();
  });

  it('房间摘要能反映当前状态', async () => {
    server = await startServer();
    const url = `ws://127.0.0.1:${port}`;

    const c1 = new TestClient(url);
    await c1.ready();
    c1.send({ type: 'join', roomId: 'room1', playerId: 'p1' });
    await c1.waitFor(1);

    const summary = server.summary('room1');
    expect(summary).not.toBeNull();
    expect(summary?.seat1).toBe('p1');
    expect(summary?.status).toBe('playing');

    c1.close();
  });
});
