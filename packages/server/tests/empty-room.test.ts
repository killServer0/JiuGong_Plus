import { describe, expect, it, vi } from 'vitest';
import { GameServer } from '../src/server.js';

describe('空房回收', () => {
  it('有人在线时不回收', async () => {
    /*
     * 这是最关键的一条：两个人挂着不下棋（在聊天、在看别处），
     * 房间绝不能因为「没活动」被回收。
     */
    vi.useFakeTimers();
    try {
      const server = new GameServer(0, { emptyTimeoutMs: 1_000 });

      // 手动造一个房间并让它有在线成员
      const rooms = (server as unknown as { rooms: Map<string, unknown> }).rooms;
      const { createRoom, enterRoom } = await import('../src/room.js');
      const room = createRoom('keep');
      enterRoom(room, 'p1', 'p1', 'play');
      rooms.set('keep', room);

      const touch = (server as unknown as { touchRoom: (r: unknown) => void }).touchRoom.bind(server);
      touch(room);

      // 推进远超阈值的时间，多次扫描
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(10_000);
        (server as unknown as { sweepIdleRooms: () => void }).sweepIdleRooms();
      }

      expect(rooms.has('keep'), '有人的房间不该被回收').toBe(true);
      await server.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('没人的房间：首次扫描只开始计时，不立即关闭', async () => {
    const server = new GameServer(0, { emptyTimeoutMs: 1_000 });
    try {
      const rooms = (server as unknown as { rooms: Map<string, unknown> }).rooms;
      const { createRoom } = await import('../src/room.js');
      const room = createRoom('empty1');
      rooms.set('empty1', room);

      const sweep = (server as unknown as { sweepIdleRooms: () => void }).sweepIdleRooms.bind(server);
      sweep();

      expect(rooms.has('empty1'), '首次发现空房不该立刻删').toBe(true);

      await server.close();
    } finally {
      // nothing
    }
  });

  it('没人的房间超过阈值后被关闭', async () => {
    const server = new GameServer(0, { emptyTimeoutMs: 50 });
    try {
      const rooms = (server as unknown as { rooms: Map<string, unknown> }).rooms;
      const emptySince = (server as unknown as { emptySince: Map<string, number> }).emptySince;
      const { createRoom } = await import('../src/room.js');
      const room = createRoom('empty2');
      rooms.set('empty2', room);

      const sweep = (server as unknown as { sweepIdleRooms: () => void }).sweepIdleRooms.bind(server);

      // 第一次扫描：登记计时
      sweep();
      expect(rooms.has('empty2')).toBe(true);

      // 把计时点往前挪，模拟「已经过了很久」
      emptySince.set('empty2', Date.now() - 100);

      // 第二次扫描：到点关闭
      sweep();
      expect(rooms.has('empty2'), '超时的空房应被关闭').toBe(false);
    } finally {
      await server.close();
    }
  });

  it('超时前有人回来 → 计时取消，房间继续', async () => {
    /*
     * 这条对应「暂时退出还能回来」：
     * 玩家 A 退出、玩家 B 还在；然后 B 也退了；然后 A 回来 —— 房间必须还在。
     */
    const server = new GameServer(0, { emptyTimeoutMs: 50 });
    try {
      const rooms = (server as unknown as { rooms: Map<string, unknown> }).rooms;
      const emptySince = (server as unknown as { emptySince: Map<string, number> }).emptySince;
      const { createRoom, enterRoom } = await import('../src/room.js');
      const room = createRoom('back');
      rooms.set('back', room);

      const sweep = (server as unknown as { sweepIdleRooms: () => void }).sweepIdleRooms.bind(server);
      const touch = (server as unknown as { touchRoom: (r: unknown) => void }).touchRoom.bind(server);

      // 空房 → 开始计时
      sweep();
      expect(emptySince.has('back'), '应已开始计时').toBe(true);

      // 有人回来
      enterRoom(room, 'p1', 'p1', 'play');
      touch(room);

      expect(emptySince.has('back'), '有人回来应取消计时').toBe(false);

      // 再推进很久也不该关
      emptySince.set('back', Date.now() - 1000);
      enterRoom(room, 'p2', 'p2', 'play');
      touch(room);
      sweep();

      expect(rooms.has('back'), '有人回来房间必须还在').toBe(true);
    } finally {
      await server.close();
    }
  });

  it('roomRemainMs 返回剩余保留时间', async () => {
    const server = new GameServer(0, { emptyTimeoutMs: 300_000 });
    try {
      const rooms = (server as unknown as { rooms: Map<string, unknown> }).rooms;
      const { createRoom } = await import('../src/room.js');
      rooms.set('rm', createRoom('rm'));

      const sweep = (server as unknown as { sweepIdleRooms: () => void }).sweepIdleRooms.bind(server);
      sweep();

      const remain = server.roomRemainMs('rm');
      console.log('   剩余保留: ' + remain + 'ms');
      expect(remain, '应是接近 300 秒的剩余时间').toBeGreaterThan(290_000);
      expect(remain).toBeLessThanOrEqual(300_000);

      // 不存在的房间 → null
      expect(server.roomRemainMs('nope')).toBeNull();
    } finally {
      await server.close();
    }
  });

  it('默认保留 300 秒', () => {
    const server = new GameServer(0);
    const t = (server as unknown as { emptyTimeoutMs: number }).emptyTimeoutMs;
    expect(t, '默认应是 300_000ms').toBe(300_000);
  });
});
