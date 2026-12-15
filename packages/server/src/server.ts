/**
 * 九宫 Plus · WebSocket 服务器
 *
 * 传输层用 ws（成熟、活跃维护）。核心对局逻辑在 room.ts，与传输解耦 ——
 * 这样房间逻辑可以单独测试，不需要起网络。
 *
 * 协议见 @jiugong/protocol。
 */

import { WebSocketServer, type WebSocket } from 'ws';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import {
  PROTOCOL_VERSION,
  SPECTATOR_SEAT,
  decodeClient,
  encode,
  type ClientMessage,
  type PlayerId,
  type RoomId,
  type ServerMessage,
} from '@jiugong/protocol';
import type { Player } from '@jiugong/rules-core';
import { RECORD_FORMAT_VERSION, RULES_VERSION } from '@jiugong/rules-core';
import { createInitialState, replayToFinal } from '@jiugong/rules-core';
import { parseFilter, parseSort, queryArchives } from './query.js';
import {
  DEFAULT_MAX_ARCHIVED,
  SNAPSHOT_VERSION,
  summarize,
  type RoomSnapshot,
  type RoomStore,
} from './store.js';
import {
  actionsSince,
  createRoom,
  joinAsSpectator,
  joinRoom,
  leaveSpectator,
  roomSummary,
  setOnline,
  spectatorIds,
  spectatorNames,
  submitAction,
  type Room,
} from './room.js';

/** 一个已连接的客户端 */
interface Client {
  readonly socket: WebSocket;
  readonly playerId: PlayerId;
  readonly roomId: RoomId;
  /** 已收到的最后一个动作序号（用于重连补发） */
  lastSeq: number;
  /** 是否为观战者（不占座位、不能落子） */
  readonly spectator: boolean;
}

/** 服务器 */
/** 观战者上限默认值 */
export const DEFAULT_MAX_SPECTATORS = 10;

export interface GameServerOptions {
  /** 房间存储。省略则不持久化（纯内存，等同于旧行为）。 */
  readonly store?: RoomStore | undefined;
  /** 是否启用持久化 */
  readonly persist?: boolean | undefined;
  /** 单房间观战者上限，默认 10；传 0 表示不限 */
  readonly maxSpectators?: number | undefined;
  /** 归档保留场数，默认 50；传 0 表示不限 */
  readonly maxArchived?: number | undefined;
}

export class GameServer {
  private readonly rooms = new Map<RoomId, Room>();
  private readonly clients = new Set<Client>();
  private readonly wss: WebSocketServer;
  private readonly httpServer: Server;
  private readonly store: RoomStore | null;
  private readonly maxSpectators: number;
  private readonly maxArchived: number;

  constructor(
    private readonly port = 5181,
    options: GameServerOptions = {},
  ) {
    this.store = options.persist === false ? null : (options.store ?? null);
    this.maxSpectators = options.maxSpectators ?? DEFAULT_MAX_SPECTATORS;
    this.maxArchived = options.maxArchived ?? DEFAULT_MAX_ARCHIVED;
    this.httpServer = createServer((req, res) => {
      void this.handleHttp(req, res);
    });

    this.wss = new WebSocketServer({ server: this.httpServer });
    this.wss.on('connection', (socket) => this.onConnection(socket));
  }

  /**
   * HTTP 接口。
   *
   * 只读、无鉴权 —— 归档是公开战绩，不含任何隐私信息。
   * 但**不接受客户端指定文件路径**：roomId 一律走 store 的清洗逻辑。
   */
  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');

    const json = (code: number, body: unknown): void => {
      const payload = JSON.stringify(body);
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        // 允许浏览器直接 fetch（客户端开发时端口不同）
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      });
      res.end(payload);
    };

    // CORS 预检：浏览器发 DELETE 前会先问
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type, accept',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }

    try {
      // 健康检查
      if (url.pathname === '/health') {
        json(200, {
          ok: true,
          rooms: this.rooms.size,
          clients: this.clients.size,
          persistent: this.store !== null,
          maxSpectators: this.maxSpectators,
          maxArchived: this.maxArchived,
        });
        return;
      }

      // 归档列表（支持筛选、排序、分页）
      if (url.pathname === '/archive' && req.method === 'GET') {
        if (!this.store) {
          json(200, {
            ok: true,
            persistent: false,
            total: 0,
            archives: [],
            hasMore: false,
          });
          return;
        }

        const all = (await this.store.loadArchived()).map(summarize);

        const filter = parseFilter(url.searchParams);
        const sort = parseSort(url.searchParams);

        // limit 默认 50、封顶 200 —— 防止一次拉爆
        const rawLimit = url.searchParams.get('limit');
        const limit = Math.max(
          0,
          Math.min(200, rawLimit === null ? DEFAULT_MAX_ARCHIVED : Number(rawLimit) || 0),
        );

        const page = queryArchives(all, filter, sort, {
          offset: Number(url.searchParams.get('offset') ?? '0') || 0,
          limit,
        });

        json(200, {
          ok: true,
          persistent: true,
          total: page.total,
          offset: page.offset,
          hasMore: page.hasMore,
          archives: page.items,
        });
        return;
      }

      // 单场归档（完整存档，可直接导入客户端回放）
      if (url.pathname.startsWith('/archive/')) {
        if (!this.store) {
          json(404, { ok: false, reason: '服务端未启用持久化' });
          return;
        }

        const roomId = decodeURIComponent(url.pathname.slice('/archive/'.length));
        if (!roomId) {
          json(400, { ok: false, reason: '缺少 roomId' });
          return;
        }

        // 删除归档
        if (req.method === 'DELETE') {
          const snap = await this.store.load(roomId);
          if (!snap) {
            json(404, { ok: false, reason: '找不到这场对局' });
            return;
          }
          // ⚠️ 只允许删已结束的归档 —— 删掉进行中的对局等于把玩家踢出局
          if (!snap.finished) {
            json(409, { ok: false, reason: '进行中的对局不能删除' });
            return;
          }
          await this.store.remove(roomId);

          // 同步从内存里移除（如果是刚结束还没清掉的）
          this.rooms.delete(roomId);

          json(200, { ok: true, deleted: roomId });
          return;
        }

        if (req.method !== 'GET') {
          json(405, { ok: false, reason: '不支持的方法' });
          return;
        }

        const snap = await this.store.load(roomId);
        if (!snap) {
          json(404, { ok: false, reason: '找不到这场对局' });
          return;
        }

        // 转成与客户端存档格式一致的结构，前端可直接喂给 importSave
        json(200, {
          ok: true,
          roomId: snap.roomId,
          seat1: snap.seat1?.name || snap.seat1?.playerId || null,
          seat2: snap.seat2?.name || snap.seat2?.playerId || null,
          finished: snap.finished,
          save: {
            version: RECORD_FORMAT_VERSION,
            rulesVersion: RULES_VERSION,
            meta: {
              playerA: snap.seat1?.name || 'A',
              playerB: snap.seat2?.name || 'B',
              startedAt: snap.savedAt,
              note: `归档 · ${snap.roomId}`,
            },
            actions: snap.actions,
          },
        });
        return;
      }

      json(404, { ok: false, reason: '未知路径' });
    } catch (e: unknown) {
      json(500, { ok: false, reason: e instanceof Error ? e.message : String(e) });
    }
  }

  /**
   * 启动监听。
   *
   * 启动前先从存储恢复房间 —— 这样客户端一连上来就能拿回进行中的对局。
   */
  async listen(): Promise<void> {
    await this.restore();

    return new Promise((resolve) => {
      this.httpServer.listen(this.port, () => resolve());
    });
  }

  /**
   * 从存储恢复房间。
   *
   * ⚠️ **不信任磁盘上的 state**：用动作流重新跑一遍内核，
   * 与 disk 上的 state 比对。不一致说明快照坏了或被改过，
   * 以**重算结果**为准（动作流是唯一真相）。
   *
   * 动作流本身跑不通（非法动作）时，整个房间丢弃 —— 半个坏房间
   * 比重开一局更有害。
   */
  private async restore(): Promise<void> {
    if (!this.store) return;

    const snapshots = await this.store.loadAll();
    let restored = 0;
    let dropped = 0;

    for (const snap of snapshots) {
      try {
        const state = replayToFinal(createInitialState(), snap.actions);

        const room: Room = {
          roomId: snap.roomId,
          seat1: snap.seat1 ? { ...snap.seat1, online: false } : null,
          seat2: snap.seat2 ? { ...snap.seat2, online: false } : null,
          spectators: new Map(),
          actions: snap.actions.map((action, i) => ({ seq: i, action, by: 1 as Player })),
          state,
          nextSeq: snap.actions.length,
        };

        this.rooms.set(room.roomId, room);
        restored++;
      } catch {
        // 动作流跑不通 —— 这个房间作废
        dropped++;
        await this.store.remove(snap.roomId);
      }
    }

    // 启动时也清一次：上次可能没清完（例如进程被强杀）
    if (this.maxArchived > 0) {
      const pruned = await this.store.pruneArchived(this.maxArchived);
      if (pruned > 0) console.log(`[persist] 启动清理：删除 ${pruned} 场旧归档`);
    }

    if (restored > 0 || dropped > 0) {
      console.log(`[persist] 恢复 ${restored} 个房间${dropped > 0 ? `，丢弃 ${dropped} 个损坏房间` : ''}`);
    }
  }

  /** 把房间写入存储（失败不阻塞对局） */
  private persistRoom(room: Room): void {
    if (!this.store) return;

    const snapshot: RoomSnapshot = {
      version: SNAPSHOT_VERSION,
      roomId: room.roomId,
      // online 是连接态，不落盘（恢复时一律 false）
      seat1: room.seat1 ? { ...room.seat1, online: false } : null,
      seat2: room.seat2 ? { ...room.seat2, online: false } : null,
      actions: room.actions.map((r) => r.action),
      state: room.state,
      nextSeq: room.nextSeq,
      savedAt: new Date().toISOString(),
      // 对局结束后进归档目录，不再参与启动恢复
      finished: room.state.status !== 'playing',
    };

    void this.store
      .save(snapshot)
      .then(async () => {
        // 对局刚结束 → 触发一次归档清理
        if (snapshot.finished && this.maxArchived > 0) {
          const removed = await this.store!.pruneArchived(this.maxArchived);
          if (removed > 0) {
            console.log(`[persist] 归档清理：删除 ${removed} 场旧对局（保留 ${this.maxArchived} 场）`);
          }
        }
      })
      .catch((e: unknown) => {
        console.error('[persist] 保存失败:', e instanceof Error ? e.message : String(e));
      });
  }

  /** 关闭 */
  async close(): Promise<void> {
    for (const c of this.clients) c.socket.close();
    this.clients.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => resolve());
    });
  }

  private getRoom(roomId: RoomId): Room {
    let room = this.rooms.get(roomId);
    if (!room) {
      room = createRoom(roomId);
      this.rooms.set(roomId, room);
    }
    return room;
  }

  private send(client: Client, message: ServerMessage): void {
    if (client.socket.readyState === client.socket.OPEN) {
      client.socket.send(encode(message));
    }
  }

  private broadcast(room: Room, message: ServerMessage, exceptPlayerId?: PlayerId): void {
    for (const c of this.clients) {
      if (c.roomId !== room.roomId) continue;
      if (exceptPlayerId && c.playerId === exceptPlayerId) continue;
      this.send(c, message);
    }
  }

  /** 广播观战者名册（发给房间里的所有人，含观战者自己） */
  private broadcastSpectators(room: Room): void {
    this.broadcast(room, {
      type: 'spectators',
      roomId: room.roomId,
      spectators: spectatorIds(room),
      names: spectatorNames(room),
    });
  }

  private onConnection(socket: WebSocket): void {
    let client: Client | null = null;

    socket.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = decodeClient(raw.toString());
      } catch {
        socket.send(encode({ type: 'error', message: '消息格式非法' }));
        return;
      }

      try {
        client = this.handleMessage(socket, client, msg);
      } catch (e) {
        socket.send(
          encode({
            type: 'error',
            message: e instanceof Error ? e.message : '服务器内部错误',
          }),
        );
      }
    });

    socket.on('close', () => {
      if (!client) return;
      const room = this.rooms.get(client.roomId);
      if (room) {
        setOnline(room, client.playerId, false);
        // 观战者离场要从名册里移除，否则列表会一直累积
        if (client.spectator) {
          leaveSpectator(room, client.playerId);
          this.broadcastSpectators(room);
        }
        this.broadcast(room, { type: 'opponent', playerId: client.playerId, online: false });
      }
      this.clients.delete(client);
    });
  }

  private handleMessage(
    socket: WebSocket,
    existing: Client | null,
    msg: ClientMessage,
  ): Client | null {
    switch (msg.type) {
      case 'join': {
        const room = this.getRoom(msg.roomId);

        // 观战者：不占座位，只接收广播
        let seat: Player | 0;
        if (msg.spectator) {
          const r = joinAsSpectator(room, msg.playerId, msg.name ?? '', this.maxSpectators);
          if (!r.ok) {
            // 上限已满：明确告诉客户端原因，而不是让它干等
            this.send(
              {
                socket,
                playerId: msg.playerId,
                roomId: msg.roomId,
                lastSeq: -1,
                spectator: true,
              },
              { type: 'error', message: r.reason },
            );
            socket.close();
            return null;
          }
          seat = SPECTATOR_SEAT;
        } else {
          seat = joinRoom(room, msg.playerId, msg.name ?? '');
        }

        const client: Client = {
          socket,
          playerId: msg.playerId,
          roomId: msg.roomId,
          lastSeq: -1,
          spectator: seat === SPECTATOR_SEAT,
        };
        this.clients.add(client);

        this.send(client, {
          type: 'welcome',
          protocolVersion: PROTOCOL_VERSION,
          room: {
            roomId: room.roomId,
            seat1: room.seat1?.playerId ?? null,
            seat2: room.seat2?.playerId ?? null,
            yourSeat: seat,
            spectators: spectatorIds(room),
            spectatorNames: spectatorNames(room),
          },
          actions: room.actions,
          snapshot: room.state,
        });

        // 座位变化也落盘 —— 否则重启后座位丢失，玩家重连会坐到别的位置
        if (seat !== SPECTATOR_SEAT) this.persistRoom(room);

        // 通知房间里其他人有人进来了
        this.broadcast(room, { type: 'opponent', playerId: msg.playerId, online: true }, msg.playerId);

        // 观战者名册变化要广播给**所有人**（含刚进来的这个），
        // 否则已在场的人不知道有人来了、新来的人也不知道还有谁
        if (seat === SPECTATOR_SEAT) {
          this.broadcastSpectators(room);
        }
        return client;
      }

      case 'action': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const result = submitAction(room, existing.playerId, msg.action);
        if (!result.ok) {
          this.send(existing, {
            type: 'rejected',
            seq: msg.seq,
            reason: result.reason,
            snapshot: room.state,
          });
          return existing;
        }

        existing.lastSeq = result.action.seq;

        // 落盘：每一步都写，保证崩溃后能恢复到最后一手
        this.persistRoom(room);

        this.broadcast(room, {
          type: 'state',
          roomId: room.roomId,
          actions: [result.action],
          snapshot: room.state,
        });
        return existing;
      }

      case 'resync': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const missed = actionsSince(room, existing.lastSeq + 1);
        this.send(existing, {
          type: 'state',
          roomId: room.roomId,
          actions: missed,
          snapshot: room.state,
        });
        existing.lastSeq = room.nextSeq - 1;
        return existing;
      }

      case 'leave': {
        if (!existing) return null;
        const room = this.rooms.get(existing.roomId);
        if (room) {
          setOnline(room, existing.playerId, false);
          if (existing.spectator) {
            leaveSpectator(room, existing.playerId);
            this.broadcastSpectators(room);
          }
          this.broadcast(room, { type: 'opponent', playerId: existing.playerId, online: false });
        }
        this.clients.delete(existing);
        socket.close();
        return null;
      }
    }
  }

  /** 列出所有房间（调试 / 测试用） */
  listRooms(): string[] {
    return [...this.rooms.keys()];
  }

  /** 房间摘要（调试 / 测试用） */
  summary(roomId: RoomId) {
    const room = this.rooms.get(roomId);
    return room ? roomSummary(room) : null;
  }
}
