/**
 * 九宫 Plus · 房间机制（YGOMobile 式）
 *
 * 用户提的四条要求，逐条对应：
 *   1. 输入相同房号进同一房间
 *   2. 进房可选「上桌」或「观战」
 *   3. 上桌满了，后面进来的**自动转观战**（不挡在门外）
 *   4. 桌上有空位时，观战者可以**切回上桌**
 *   5. 对局已开始也能**中途加入观战**
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { encode, decodeServer } from '@jiugong/protocol';
import type { ClientMessage, ServerMessage, RoomInfo } from '@jiugong/protocol';
import { GameServer } from '../src/server.js';
import {
  createRoom,
  enterRoom,
  freeSeat,
  hasMembers,
  hasOnlineMembers,
  leaveRoom,
  roleOf,
  seatName,
  sitDown,
  standUp,
} from '../src/room.js';

/* ================================================================== *
 * 纯房间层（不起网络）
 * ================================================================== */

describe('enterRoom —— 进房意图与座位分配', () => {
  it('想打 + 空房 → 坐 seat1', () => {
    const room = createRoom('r');
    const r = enterRoom(room, 'p1', '甲', 'play');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('seat1');
    expect(r.seat).toBe(1);
    expect(r.downgraded).toBe(false);
  });

  it('想打 + 已有一人 → 坐 seat2', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    const r = enterRoom(room, 'p2', '乙', 'play');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('seat2');
    expect(r.seat).toBe(2);
  });

  it('**想打 + 满座 → 自动降级为观战**（不挡在门外）', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    enterRoom(room, 'p2', '乙', 'play');

    const r = enterRoom(room, 'p3', '丙', 'play');
    expect(r.ok, '不该拒绝，应降级').toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('spectator');
    expect(r.seat).toBe(0);
    expect(r.downgraded, 'downgraded 应为 true，客户端据此提示').toBe(true);
  });

  it('只想看 → 观战，即使有空位也不坐', () => {
    const room = createRoom('r');
    const r = enterRoom(room, 'p1', '甲', 'spectate');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('spectator');
    expect(r.downgraded).toBe(false);
  });

  it('repeat join 幂等：不重复占座', () => {
    const room = createRoom('r');
    const r1 = enterRoom(room, 'p1', '甲', 'play');
    const r2 = enterRoom(room, 'p1', '甲', 'play');
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(r1.role).toBe('seat1');
    expect(r2.role).toBe('seat1');
    expect(room.seat1?.playerId).toBe('p1');
    expect(room.seat2).toBeNull();
  });

  it('坐在座位上的人要求观战 → 让出座位', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    const r = enterRoom(room, 'p1', '甲', 'spectate');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('spectator');
    expect(room.seat1, '座位应空出来').toBeNull();
    expect(freeSeat(room)).toBe(1);
  });

  it('观战上限满时，想打的人既坐不下也观不了 → 拒绝并说明', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    enterRoom(room, 'p2', '乙', 'play');
    // 观战上限 1
    enterRoom(room, 'p3', '丙', 'play', 1);
    const r = enterRoom(room, 'p4', '丁', 'play', 1);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('已满');
  });

  it('改名：重连时更新显示名', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '旧名', 'play');
    enterRoom(room, 'p1', '新名', 'play');
    expect(seatName(room, 1)).toBe('新名');
  });
});

describe('sitDown —— 观战者切回上桌', () => {
  it('**有空位时可以上桌**', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play'); // seat1
    enterRoom(room, 'p2', '乙', 'spectate'); // 观战

    expect(roleOf(room, 'p2')).toBe('spectator');

    const r = sitDown(room, 'p2');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('seat2');
    expect(roleOf(room, 'p2')).toBe('seat2');
    expect(room.spectators.has('p2'), '应从观战名册移除').toBe(false);
  });

  it('满座时拒绝（不抢别人的位置）', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    enterRoom(room, 'p2', '乙', 'play');
    enterRoom(room, 'p3', '丙', 'spectate');

    const r = sitDown(room, 'p3');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('已满');
    // 位置没被抢
    expect(room.seat1?.playerId).toBe('p1');
    expect(room.seat2?.playerId).toBe('p2');
  });

  it('已经坐着的人再 sitDown 是幂等的', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    const r = sitDown(room, 'p1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('seat1');
  });

  it('空出座位后，观战者可以补位', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    enterRoom(room, 'p2', '乙', 'play');
    enterRoom(room, 'p3', '丙', 'spectate');

    // p2 离桌
    standUp(room, 'p2');
    expect(freeSeat(room)).toBe(2);

    // p3 上桌
    const r = sitDown(room, 'p3');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('seat2');
  });
});

describe('standUp —— 从座位转观战（换人接手）', () => {
  it('离桌后变成观战，座位空出', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    const r = standUp(room, 'p1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('spectator');
    expect(freeSeat(room)).toBe(1);
    expect(room.spectators.has('p1')).toBe(true);
  });

  it('观战者调用 standUp 是幂等的', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'spectate');
    const r = standUp(room, 'p1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.role).toBe('spectator');
  });

  it('不在房间里的人调用 standUp 被拒', () => {
    const room = createRoom('r');
    const r = standUp(room, 'stranger');
    expect(r.ok).toBe(false);
  });

  it('观战已满时不允许离桌（否则人会被挤出房间）', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    enterRoom(room, 'p2', '乙', 'spectate');
    // 观战上限 1，已满
    const r = standUp(room, 'p1', 1);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('无法离桌');
    expect(room.seat1, '座位不该丢').not.toBeNull();
  });
});

describe('leaveRoom 与房间状态判定', () => {
  it('leaveRoom 同时清掉座位与观战', () => {
    const room = createRoom('r');
    enterRoom(room, 'p1', '甲', 'play');
    leaveRoom(room, 'p1');
    expect(room.seat1).toBeNull();
    expect(room.spectators.size).toBe(0);
  });

  it('hasMembers / hasOnlineMembers', () => {
    const room = createRoom('r');
    expect(hasMembers(room)).toBe(false);
    expect(hasOnlineMembers(room)).toBe(false);

    enterRoom(room, 'p1', '甲', 'play');
    expect(hasMembers(room)).toBe(true);
    expect(hasOnlineMembers(room)).toBe(true);

    // 标记离线
    room.seat1!.online = false;
    expect(hasMembers(room), '成员还在').toBe(true);
    expect(hasOnlineMembers(room), '但没人在线').toBe(false);
  });
});

/* ================================================================== *
 * 端到端（真 WebSocket）
 * ================================================================== */

class C {
  private readonly socket: WebSocket;
  readonly received: ServerMessage[] = [];
  readonly room?: RoomInfo;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw) => {
      this.received.push(decodeServer(raw.toString()));
    });
  }

  async ready(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((r) => this.socket.on('open', () => r()));
  }

  send(msg: ClientMessage): void {
    this.socket.send(encode(msg));
  }

  async waitForType(type: ServerMessage['type'], timeoutMs = 5000): Promise<ServerMessage> {
    const start = Date.now();
    while (true) {
      const found = this.received.find((m) => m.type === type);
      if (found) return found;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`等 ${type} 超时（收到：${this.received.map((m) => m.type).join(',')}）`);
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.received.length - 1; i >= 0; i--) {
      const m = this.received[i]!;
      if (m.type === type) return m as Extract<ServerMessage, { type: T }>;
    }
    return undefined;
  }

  close(): void {
    this.socket.close();
  }
}

describe('端到端：多人进同一房间', () => {
  let server: GameServer | null = null;
  let url = '';

  beforeEach(async () => {
    server = new GameServer(0, { maxSpectators: 10 });
    await server.listen();
    const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
    const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
    url = `ws://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    if (server) await server.close();
    server = null;
  });

  it('相同房号进同一房间，房号不同互相隔离', async () => {
    const a = new C(url);
    const b = new C(url);
    const other = new C(url);
    for (const c of [a, b, other]) await c.ready();

    a.send({ type: 'join', roomId: 'same', playerId: 'p1', name: '甲' });
    b.send({ type: 'join', roomId: 'same', playerId: 'p2', name: '乙' });
    other.send({ type: 'join', roomId: 'different', playerId: 'p3', name: '丙' });

    await a.waitForType('welcome');
    await b.waitForType('welcome');
    await other.waitForType('welcome');

    /*
     * ⚠️ 不能断言 a 的 welcome 里 seat2 === 'p2'：
     * welcome 是 a **刚加入那一刻**的快照，那时 p2 还没进来。
     * 要看后续的 `seats` 广播。
     */
    const ra = a.last('welcome')!;
    expect(ra.room.seat1).toBe('p1');

    // 等 a 收到包含两个人的 seats 广播
    {
      const start = Date.now();
      while (true) {
        const s = a.last('seats');
        if (s && s.seat2 === 'p2') break;
        if (Date.now() - start > 3000) throw new Error('等 seats 广播超时');
        await new Promise((r) => setTimeout(r, 15));
      }
    }
    const seatsA = a.last('seats')!;
    expect(seatsA.seat1).toBe('p1');
    expect(seatsA.seat2, '后加入的 p2 应出现在广播里').toBe('p2');

    // 不同房间的人完全看不到对方
    const ro = other.last('welcome')!;
    expect(ro.room.roomId).toBe('different');
    expect(ro.room.seat2, '不同房间不该看到对方').toBeNull();
    expect(other.received.some((m) => m.type === 'seats' && m.seat2 === 'p2')).toBe(false);

    a.close();
    b.close();
    other.close();
  });

  it('**第三个人想上桌 → 自动转观战**，且收到降级标记', async () => {
    const a = new C(url);
    const b = new C(url);
    const c = new C(url);
    for (const x of [a, b, c]) await x.ready();

    a.send({ type: 'join', roomId: 'r', playerId: 'p1', role: 'play' });
    await a.waitForType('welcome');
    b.send({ type: 'join', roomId: 'r', playerId: 'p2', role: 'play' });
    await b.waitForType('welcome');
    c.send({ type: 'join', roomId: 'r', playerId: 'p3', role: 'play' });
    await c.waitForType('welcome');

    const wc = c.last('welcome')!;
    expect(wc.room.yourSeat, '应坐不上').toBe(0);
    expect(wc.room.yourRole).toBe('spectator');
    expect(wc.room.spectators).toContain('p3');

    // 服务器视角
    expect(server?.summary('r')?.seat1).toBe('p1');
    expect(server?.summary('r')?.seat2).toBe('p2');
    expect(server?.summary('r')?.spectatorCount).toBe(1);

    a.close();
    b.close();
    c.close();
  });

  it('**观战者可以上桌**（当着所有人的面广播座位变化）', async () => {
    const a = new C(url);
    const spec = new C(url);
    await a.ready();
    await spec.ready();

    a.send({ type: 'join', roomId: 'r2', playerId: 'p1', role: 'play' });
    await a.waitForType('welcome');
    spec.send({ type: 'join', roomId: 'r2', playerId: 'p2', role: 'spectate' });
    await spec.waitForType('welcome');

    expect(spec.last('welcome')!.room.yourSeat).toBe(0);

    // 上桌
    spec.send({ type: 'sit', roomId: 'r2', playerId: 'p2' });
    await spec.waitForType('welcome');

    // 等新的 welcome（第 2 条）
    const start = Date.now();
    while (spec.received.filter((m) => m.type === 'welcome').length < 2) {
      if (Date.now() - start > 3000) throw new Error('等第二次 welcome 超时');
      await new Promise((r) => setTimeout(r, 15));
    }

    const welcomes = spec.received.filter((m) => m.type === 'welcome');
    const w2 = welcomes[welcomes.length - 1]!;
    expect(w2.room.yourSeat, '上桌后应坐在 seat2').toBe(2);
    expect(w2.room.yourRole).toBe('seat2');

    // 座位变化也广播给了房间里的所有人
    const seatsMsg = a.last('seats');
    expect(seatsMsg).toBeDefined();
    expect(seatsMsg!.seat2).toBe('p2');

    a.close();
    spec.close();
  });

  it('离桌后座位空出，别人能补位', async () => {
    const a = new C(url);
    const b = new C(url);
    const c = new C(url);
    for (const x of [a, b, c]) await x.ready();

    a.send({ type: 'join', roomId: 'r3', playerId: 'p1', role: 'play' });
    b.send({ type: 'join', roomId: 'r3', playerId: 'p2', role: 'play' });
    c.send({ type: 'join', roomId: 'r3', playerId: 'p3', role: 'play' });
    await a.waitForType('welcome');
    await b.waitForType('welcome');
    await c.waitForType('welcome');

    // p2 离桌
    b.send({ type: 'stand', roomId: 'r3', playerId: 'p2' });
    await new Promise((r) => setTimeout(r, 200));

    expect(server?.summary('r3')?.seat2).toBeNull();

    // p3 上桌
    c.send({ type: 'sit', roomId: 'r3', playerId: 'p3' });
    await new Promise((r) => setTimeout(r, 200));

    expect(server?.summary('r3')?.seat2).toBe('p3');

    a.close();
    b.close();
    c.close();
  });

  it('**对局已开始也能中途加入观战**', async () => {
    const a = new C(url);
    const b = new C(url);
    await a.ready();
    await b.ready();

    a.send({ type: 'join', roomId: 'mid', playerId: 'p1', role: 'play' });
    b.send({ type: 'join', roomId: 'mid', playerId: 'p2', role: 'play' });
    await a.waitForType('welcome');
    await b.waitForType('welcome');

    // 先走两步
    a.send({ type: 'action', roomId: 'mid', seq: 0, action: { type: 'drop', board: 1, cell: 1 } });
    await b.waitForType('state');
    b.send({ type: 'action', roomId: 'mid', seq: 1, action: { type: 'drop', board: 1, cell: 2 } });
    await a.waitForType('state');

    // 第三个人中途进来观战
    const late = new C(url);
    await late.ready();
    late.send({ type: 'join', roomId: 'mid', playerId: 'p3', role: 'spectate' });
    const w = await late.waitForType('welcome');

    if (w.type === 'welcome') {
      expect(w.actions.length, 'welcome 应带完整动作流').toBe(2);
      expect(w.snapshot.moveCount, '应看到当前进度').toBe(2);
    }

    a.close();
    b.close();
    late.close();
  });

  it('断线后重连能拿回原座位（不立刻清理成员）', async () => {
    const a = new C(url);
    await a.ready();
    a.send({ type: 'join', roomId: 'rc', playerId: 'p1', name: '甲', role: 'play' });
    await a.waitForType('welcome');

    a.close();
    await new Promise((r) => setTimeout(r, 300));

    // 重连
    const a2 = new C(url);
    await a2.ready();
    a2.send({ type: 'join', roomId: 'rc', playerId: 'p1', name: '甲', role: 'play' });
    const w = await a2.waitForType('welcome');

    if (w.type === 'welcome') {
      expect(w.room.yourSeat, '应回到原座位').toBe(1);
    }

    a2.close();
  });
});
