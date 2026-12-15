/**
 * 九宫 Plus · WebSocket 服务器
 *
 * 传输层用 ws（成熟、活跃维护）。核心对局逻辑在 room.ts，与传输解耦 ——
 * 这样房间逻辑可以单独测试，不需要起网络。
 *
 * 协议见 @jiugong/protocol。
 */

import { WebSocketServer, type WebSocket } from 'ws';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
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
import {
  actionsSince,
  createRoom,
  joinAsSpectator,
  joinRoom,
  leaveSpectator,
  roomSummary,
  setOnline,
  spectatorIds,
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
export class GameServer {
  private readonly rooms = new Map<RoomId, Room>();
  private readonly clients = new Set<Client>();
  private readonly wss: WebSocketServer;
  private readonly httpServer: Server;

  constructor(private readonly port = 5181) {
    this.httpServer = createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, rooms: this.rooms.size, clients: this.clients.size }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    this.wss = new WebSocketServer({ server: this.httpServer });
    this.wss.on('connection', (socket) => this.onConnection(socket));
  }

  /** 启动监听 */
  listen(): Promise<void> {
    return new Promise((resolve) => {
      this.httpServer.listen(this.port, () => resolve());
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
        if (client.spectator) leaveSpectator(room, client.playerId);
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
          joinAsSpectator(room, msg.playerId, msg.name ?? '');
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
          },
          actions: room.actions,
          snapshot: room.state,
        });

        // 通知房间里其他人有人进来了
        this.broadcast(room, { type: 'opponent', playerId: msg.playerId, online: true }, msg.playerId);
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
          if (existing.spectator) leaveSpectator(room, existing.playerId);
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
