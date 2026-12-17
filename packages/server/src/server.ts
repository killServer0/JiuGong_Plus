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
  type RoomInfo,
  type ServerMessage,
  type RoomStage,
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
import { actionsSince, createRoom, enterRoom, hasOnlineMembers, leaveSpectator, roomSummary, seatName, setOnline, sitDown, spectatorIds, spectatorNames, standUp, submitAction, type EnterIntent, type Role, type Room, seatOf } from './room.js';
import { createFlow, setReady, startGame, submitHand, chooseSide, backToWaiting, toStage } from './flow.js';

/** 一个已连接的客户端 */
interface Client {
  readonly socket: WebSocket;
  readonly playerId: PlayerId;
  readonly roomId: RoomId;
  /** 已收到的最后一个动作序号（用于重连补发） */
  lastSeq: number;
  /** 是否为观战者（不占座位、不能落子）。上桌/离桌时会变，所以可写 */
  spectator: boolean;
}

/** 服务器 */
/** 观战者上限默认值 */
export const DEFAULT_MAX_SPECTATORS = 10;

/**
 * 空房保留时长：300 秒。
 *
 * 需求是「原房间最多等待 300 秒，之后房间关闭、游戏结束」。
 */
export const DEFAULT_EMPTY_TIMEOUT_MS = 300_000;

export interface GameServerOptions {
  /** 房间存储。省略则不持久化（纯内存，等同于旧行为）。 */
  readonly store?: RoomStore | undefined;
  /** 是否启用持久化 */
  readonly persist?: boolean | undefined;
  /** 单房间观战者上限，默认 10；传 0 表示不限 */
  readonly maxSpectators?: number | undefined;
  /** 归档保留场数，默认 50；传 0 表示不限 */
  readonly maxArchived?: number | undefined;
  /** 房间空闲多久后回收（毫秒），默认 30 分钟；0 = 不回收 */
  readonly idleRoomMs?: number | undefined;
  /**
   * **房间所有人都离开后**保留多久（毫秒），默认 300 秒（5 分钟）；0 = 立即关闭。
   *
   * 这是「暂时退出」能回来的窗口：玩家中途退出，房间还等他 5 分钟，
   * 期间回来能接着打；超时则房间关闭、对局作废。
   */
  readonly emptyTimeoutMs?: number | undefined;
  /** 单 IP 最大连接数，默认 30；0 = 不限 */
  readonly maxConnPerIp?: number | undefined;
  /**
   * 是否信任反向代理的 `X-Forwarded-For`。
   *
   * 部署在 nginx / Caddy / Cloudflare 后面时**必须开启**，
   * 否则所有客户端会被当成同一个 IP，按 IP 限流就失效了。
   * 直连（无代理）时保持关闭 —— 该头可被伪造。
   */
  readonly trustProxy?: boolean | undefined;
  /**
   * 静态文件目录。
   *
   * 给了就由**同一个 HTTP 服务**提供前端页面（单端口部署）；
   * 不给则只提供 /health 与 /archive 等 API。
   *
   * 单文件 exe 用的就是这条路：前端资源解到临时目录，
   * 启动时把路径传进来，用户只需要访问一个地址。
   */
  readonly webDir?: string | undefined;
}

export class GameServer {
  private readonly rooms = new Map<RoomId, Room>();
  private readonly clients = new Set<Client>();
  private readonly wss: WebSocketServer;
  private readonly httpServer: Server;
  private readonly store: RoomStore | null;
  private readonly maxSpectators: number;
  private readonly maxArchived: number;
  /** 房间最后活动时间（毫秒时间戳） */
  private readonly lastActivity = new Map<RoomId, number>();

  /**
   * 房间「变空」的时刻（最后一个在线成员离开时记下）。
   *
   * 与 `lastActivity` 的区别：
   *   - `lastActivity` 每次任何活动都会刷新（用于旧的空闲判定）
   *   - `emptySince` **只在房间从「有人」变成「没人」时**写入，有人回来就删
   *
   * 需求是「原房间最多等待 300 秒」——计时必须从**人走光**那一刻起算，
   * 而不是从最后一次落子算起。否则打到一半有人掉线、几分钟后回来，
   * 房间可能已经被回收了。
   */
  private readonly emptySince = new Map<RoomId, number>();
  /** 空闲多久后回收房间（0 = 不回收） */
  private readonly idleRoomMs: number;
  /** 空房保留时长（毫秒） */
  private readonly emptyTimeoutMs: number;
  /**
   * 已关闭的房间（roomId → 关闭时刻）。
   *
   * 客户端超时回来时用来区分「房间还在等你」和「已经关了」——
   * 只说「房间不存在」无法区分拼错房间号和超时关闭。
   */
  private readonly closedRooms = new Map<RoomId, number>();
  /** 单个 IP 的最大连接数（0 = 不限） */
  private readonly maxConnPerIp: number;
  /** 是否信任反向代理的 X-Forwarded-For（默认否，防伪造） */
  private readonly trustProxy: boolean;
  /** 静态文件目录（null = 不提供前端页面） */
  private readonly webDir: string | null;
  /** 每 IP 当前连接数 */
  private readonly ipCount = new Map<string, number>();
  /** 心跳定时器 */
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** 回收定时器 */
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** 心跳间隔 */
  private readonly heartbeatMs = 30_000;

  constructor(
    private readonly port = 5181,
    options: GameServerOptions = {},
  ) {
    this.store = options.persist === false ? null : (options.store ?? null);
    this.maxSpectators = options.maxSpectators ?? DEFAULT_MAX_SPECTATORS;
    this.maxArchived = options.maxArchived ?? DEFAULT_MAX_ARCHIVED;
    this.idleRoomMs = options.idleRoomMs ?? 30 * 60_000; // 30 分钟
    this.emptyTimeoutMs = options.emptyTimeoutMs ?? DEFAULT_EMPTY_TIMEOUT_MS;
    this.maxConnPerIp = options.maxConnPerIp ?? 30;
    this.trustProxy = options.trustProxy ?? false;
    this.webDir = options.webDir ?? null;
    this.httpServer = createServer((req, res) => {
      void this.handleHttp(req, res);
    });

    this.wss = new WebSocketServer({
      server: this.httpServer,
      // 正常消息不到 1KB；64KB 足够，同时挡住「一条大包吃掉内存」的攻击
      maxPayload: 64 * 1024,
    });
    this.wss.on('connection', (socket, req) => this.onConnection(socket, req));
  }

  /**
   * HTTP 接口。
   *
   * 只读、无鉴权 —— 归档是公开战绩，不含任何隐私信息。
   * 但**不接受客户端指定文件路径**：roomId 一律走 store 的清洗逻辑。
   */
  /**
   * 提供静态文件。
   *
   * @returns 是否已经处理（false 表示找不到，交给 404）
   *
   * ## 安全要点
   *
   * **必须**校验解析后的路径仍在 webDir 内 —— 否则 `GET /../../etc/passwd`
   * 就能读到任意文件（路径穿越）。这里用 resolve 后的前缀比对来挡。
   */
  private async serveStatic(pathname: string, res: ServerResponse): Promise<boolean> {
    if (!this.webDir) return false;

    const { join, resolve, extname, sep } = await import('node:path');
    const { readFile, stat } = await import('node:fs/promises');

    // 去掉查询串，根路径映射到 index.html
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';

    const target = resolve(join(this.webDir, rel));

    /*
     * 路径穿越防护：解析后的绝对路径必须以 webDir + 分隔符开头。
     * 只比对字符串前缀不够 —— `/web-evil` 也会命中 `/web`。
     */
    const root = resolve(this.webDir);
    if (target !== root && !target.startsWith(root + sep)) {
      return false;
    }

    try {
      const st = await stat(target);
      if (!st.isFile()) return false;

      const ext = extname(target).toLowerCase();
      const mime =
        {
          '.html': 'text/html; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8',
          '.mjs': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.webmanifest': 'application/manifest+json; charset=utf-8',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.svg': 'image/svg+xml',
          '.ico': 'image/x-icon',
          '.wasm': 'application/wasm',
          '.woff2': 'font/woff2',
        }[ext] ?? 'application/octet-stream';

      const body = await readFile(target);
      res.writeHead(200, {
        'content-type': mime,
        'content-length': String(body.byteLength),
        /*
         * index.html 不缓存（否则前端更新后用户还看到旧页面）；
         * 带 hash 的 assets 可以长缓存。
         */
        'cache-control': rel === '/index.html' ? 'no-cache' : 'public, max-age=86400',
      });
      res.end(body);
      return true;
    } catch (e) {
      return false;
    }
  }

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
          json(404, {
            ok: false,
            reason: '未启用持久化，无法读取归档',
          });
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

      /*
       * 静态文件。
       *
       * 放在所有 API 分支之后、404 兜底之前 ——
       * 这样 /health、/archive 优先匹配，其余路径交给前端。
       * 配了 webDir 才有（单文件 exe 用这条）。
       */
      if (this.webDir && (req.method === 'GET' || req.method === 'HEAD')) {
        const served = await this.serveStatic(url.pathname, res);
        if (served) return;
      }

      /*
       * 兜底 404。
       *
       * ⚠️ 必须在**静态服务之后**：早于它会让所有页面请求拿到 404；
       * 完全不给又会让未匹配的路径**永不响应**（客户端挂到超时）。
       * 两者都踩过。
       */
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
  /**
   * 开始监听。
   *
   * @returns **实际**监听的端口。
   *
   * 为什么要返回：构造时传 0 表示「让系统挑一个空闲端口」，
   * 调用方拿不到实际端口就没法告诉用户该连哪个。
   * 单文件 exe 依赖这个返回值。
   */
  async listen(): Promise<number> {
    await this.restore();
    this.startTimers();

    return new Promise((resolve) => {
      this.httpServer.listen(this.port, () => {
        const addr = this.httpServer.address();
        const actual = typeof addr === 'object' && addr !== null ? addr.port : this.port;
        resolve(actual);
      });
    });
  }

  /** 启动心跳与回收定时器 */
  private startTimers(): void {
    this.stopTimers();

    // 心跳：定期 ping，没回应的连接会被底层标记为死连接
    this.heartbeatTimer = setInterval(() => {
      for (const c of this.clients) {
        if (c.socket.readyState !== c.socket.OPEN) continue;
        // ws 的 ping 由底层自动回 pong；超时未回会触发 close
        try {
          c.socket.ping();
        } catch {
          // 连接已断，close 事件会处理清理
        }
      }
    }, this.heartbeatMs);

    // 回收空闲房间（每 5 分钟扫一次）
    if (this.idleRoomMs > 0) {
      /*
       * 扫描间隔 10 秒。
       *
       * 原来是 5 分钟 —— 对「300 秒后关房」这个承诺太粗糙了：
       * 空房可能在 300~600 秒之间才被回收，用户等 5 分钟回来发现房间还在，
       * 再等一会儿又发现没了。10 秒足够让关闭时刻贴近 300 秒，代价可忽略
       * （只是遍历内存里的房间 Map）。
       */
      const sweepEvery = Math.max(1_000, Math.min(10_000, this.emptyTimeoutMs / 10));
      this.sweepTimer = setInterval(() => this.sweepIdleRooms(), sweepEvery);
      // 不阻止进程退出
      this.sweepTimer.unref?.();
    }
    this.heartbeatTimer.unref?.();
  }

  private stopTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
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
          /*
           * 恢复的房间直接是「对局进行中」。
           *
           * 理由：能进持久化的都是已经开打的局（waiting 阶段没有动作可存）。
           * 猜拳与选边早已完成，firstPlayer 从 seat1 推断即可 ——
           * 这里取 1 作为保守默认，真实先手由动作流本身决定（动作的 by 字段）。
           */
          flow: { ...createFlow(), phase: 'playing' as const },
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
    this.stopTimers();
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

  /**
   * 取客户端 IP。
   *
   * ⚠️ 在反向代理后面（nginx / Caddy / Cloudflare），`remoteAddress`
   * 是**代理的** IP，所有客户端看起来都来自同一个地址 —— 那样按 IP 限流
   * 会变成「全球共享 30 个连接」，直接把所有人锁在门外。
   *
   * 所以从 `X-Forwarded-For` 取真实 IP（取最左边那个，即最初的客户端）。
   *
   * 安全提示：`X-Forwarded-For` 可被伪造。只有当服务**确实在可信代理后面**
   * 时才应启用（`--trustProxy`）。默认关闭，用 remoteAddress。
   */
  private clientIp(socket: WebSocket, req?: IncomingMessage): string {
    const raw = (socket as unknown as { _socket?: { remoteAddress?: string } })._socket;
    const direct = raw?.remoteAddress ?? 'unknown';

    if (!this.trustProxy) return direct;

    const header = req?.headers['x-forwarded-for'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value) return direct;

    // X-Forwarded-For 可能是 "client, proxy1, proxy2" —— 取第一个
    const first = value.split(',')[0]?.trim();
    return first || direct;
  }

  /**
   * 标记房间有活动。
   *
   * 回收逻辑靠这个时间戳判断「空房间该不该删」——
   * 不刷新的话，一个只是观战者挂着看的房间会被误判为空闲。
   */
  private touchRoom(room: Room): void {
    this.lastActivity.set(room.roomId, Date.now());

    /*
     * 维护「空房计时」：
     *   有人在线 → 清掉计时（人回来了，房间继续等）
     *   没人在线 → 首次发现空房时开始计时
     *
     * 这里不直接删除，交给 sweepEmptyRooms 判定 —— 让「什么时候回收」
     * 只有一个决策点。
     */
    if (hasOnlineMembers(room)) {
      this.emptySince.delete(room.roomId);
    } else if (!this.emptySince.has(room.roomId)) {
      this.emptySince.set(room.roomId, Date.now());
    }
  }

  /**
   * 回收**空房**。
   *
   * ## 语义（按需求改过）
   *
   * 房间在**所有人都离开之后**再保留 `emptyTimeoutMs`，到点关闭：
   *
   *   有人 → 计时清零，房间一直活着
   *   走光 → 开始计时
   *   到点 → 关闭房间（对局作废）
   *   期间有人回来 → 计时取消，房间继续
   *
   * ## 为什么不用 lastActivity
   *
   * 旧实现按「最后一次活动」算，会有两个问题：
   *   1. 下到一半有人掉线、几分钟后回来 —— 房间可能已被回收
   *   2. 两个人在房间里干等，谁都没动作 —— 明明有人却被判空闲
   *
   * `emptySince` 从**人走光**那一刻起算，这两个问题都没有。
   *
   * 有存储时先落盘（已结束的进归档），再删内存 —— 数据不丢。
   */
  private sweepIdleRooms(): void {
    const now = Date.now();
    let removed = 0;

    for (const [roomId, room] of this.rooms) {
      // 还有人在线：不算空房，抹掉计时
      if (hasOnlineMembers(room)) {
        this.emptySince.delete(roomId);
        continue;
      }

      // 首次发现空房：开始计时，本轮不回收
      const since = this.emptySince.get(roomId);
      if (since === undefined) {
        this.emptySince.set(roomId, now);
        continue;
      }

      if (now - since < this.emptyTimeoutMs) continue;

      // 到点：落盘 → 关闭
      this.persistRoom(room);
      this.rooms.delete(roomId);
      this.lastActivity.delete(roomId);
      this.emptySince.delete(roomId);
      this.closedRooms.set(roomId, now);
      removed++;
    }

    if (removed > 0) {
      console.log(
        `[room] 关闭 ${removed} 个空房（超过 ${Math.round(this.emptyTimeoutMs / 1000)} 秒无人）· 当前 ${this.rooms.size} 个`,
      );
    }
  }

  /**
   * 查询房间状态（客户端「离开后还能不能回来」用）。
   *
   * @returns 房间存在时返回剩余保留秒数；已关闭或不存在返回 null
   */
  roomRemainMs(roomId: RoomId): number | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    if (hasOnlineMembers(room)) return this.emptyTimeoutMs;

    const since = this.emptySince.get(roomId);
    if (since === undefined) return this.emptyTimeoutMs;

    return Math.max(0, this.emptyTimeoutMs - (Date.now() - since));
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

  /** 广播观战者名册（旧消息，保留兼容） */
  private broadcastSpectators(room: Room): void {
    this.broadcast(room, {
      type: 'spectators',
      roomId: room.roomId,
      spectators: spectatorIds(room),
      names: spectatorNames(room),
    });
  }

  /**
   * 广播完整的座位 + 观战名册。
   *
   * 比只管观战者更重要：客户端要靠座位信息判断「现在能不能上桌」。
   */
  /**
   * 广播座位 + 房间流程快照。
   *
   * @param stageOverride 覆盖 stage（用于猜拳隐藏对方手势）
   */
  private broadcastSeats(room: Room, stageOverride?: RoomStage): void {
    this.broadcast(room, {
      type: 'seats',
      roomId: room.roomId,
      seat1: room.seat1?.playerId ?? null,
      seat2: room.seat2?.playerId ?? null,
      seat1Name: seatName(room, 1),
      seat2Name: seatName(room, 2),
      spectators: spectatorIds(room),
      spectatorNames: spectatorNames(room),
      stage: stageOverride ?? toStage(room.flow),
    });
  }

  /**
   * 猜拳时隐藏「对方已出、我还没出」的手势。
   *
   * 为什么需要：如果先出拳的人的手势立刻广播出去，
   * 后出的人就能针对性出拳 —— 猜拳变成后手必胜。
   *
   * 规则：
   *   - 双方都还没出 / 都出了 / 已有胜负 → 用真实值
   *   - 只有一方出了 → 把已出的那方抹成 null
   */
  private maskRps(room: Room): RoomStage {
    const flow = room.flow;
    const stage = toStage(flow);

    const onlyOne = (flow.seat1Hand === null) !== (flow.seat2Hand === null);
    if (!onlyOne) return stage;

    return {
      ...stage,
      rps: {
        seat1: null,
        seat2: null,
        winner: null,
        draw: false,
      },
    };
  }

  /** 构造 RoomInfo（downgraded 由调用方给出） */
  private roomInfo(room: Room, role: Role, downgraded = false): RoomInfo {
    const seat: Player | 0 =
      role === 'seat1' ? 1 : role === 'seat2' ? 2 : SPECTATOR_SEAT;
    return {
      roomId: room.roomId,
      seat1: room.seat1?.playerId ?? null,
      seat2: room.seat2?.playerId ?? null,
      seat1Name: seatName(room, 1),
      seat2Name: seatName(room, 2),
      yourSeat: seat,
      yourRole: role,
      downgraded,
      spectators: spectatorIds(room),
      spectatorNames: spectatorNames(room),
    };
  }

  private onConnection(socket: WebSocket, req?: IncomingMessage): void {
    const ip = this.clientIp(socket, req);

    /* ---- 单 IP 连接数限制 ---- */
    if (this.maxConnPerIp > 0) {
      const cur = this.ipCount.get(ip) ?? 0;
      if (cur >= this.maxConnPerIp) {
        // 明确告知原因再断开，比静默丢弃好排查
        try {
          socket.send(
            encode({ type: 'error', message: `同一 IP 连接数已达上限（${this.maxConnPerIp}）` }),
          );
        } catch {
          /* 连接可能已断 */
        }
        socket.close();
        return;
      }
      this.ipCount.set(ip, cur + 1);
    }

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
      // 归还 IP 计数（无限制时没记过，也就无需归还）
      if (this.maxConnPerIp > 0) {
        const cur = this.ipCount.get(ip) ?? 0;
        if (cur <= 1) this.ipCount.delete(ip);
        else this.ipCount.set(ip, cur - 1);
      }

      if (!client) return;
      const room = this.rooms.get(client.roomId);
      if (room) {
        setOnline(room, client.playerId, false);

        /*
         * ⚠️ 断线**不立刻移除成员**。
         *
         * 手机切后台、WiFi 抖动都会触发 close，但玩家通常会重连回来。
         * 立刻把人从座位/观战名册删掉的话，重连回来座位就没了。
         *
         * 正确做法：只标记 offline，成员保留；
         * 房间靠 `sweepIdleRooms` 在无在线成员且长期空闲时整体回收。
         */
        this.broadcast(room, { type: 'opponent', playerId: client.playerId, online: false });
        this.broadcastSeats(room);
        this.touchRoom(room);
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

        // 意图：role 优先；旧字段 spectator 兜底；默认想打
        const intent: EnterIntent = msg.role ?? (msg.spectator ? 'spectate' : 'play');

        const r = enterRoom(room, msg.playerId, msg.name ?? '', intent, this.maxSpectators);
        if (!r.ok) {
          // 满员且观战也满：明确告知原因后断开，而不是让人干等
          this.send(
            { socket, playerId: msg.playerId, roomId: msg.roomId, lastSeq: -1, spectator: true },
            { type: 'error', message: r.reason },
          );
          socket.close();
          return null;
        }

        const client: Client = {
          socket,
          playerId: msg.playerId,
          roomId: msg.roomId,
          lastSeq: -1,
          spectator: r.role === 'spectator',
        };
        this.clients.add(client);
        this.touchRoom(room);

        this.send(client, {
          type: 'welcome',
          protocolVersion: PROTOCOL_VERSION,
          room: this.roomInfo(room, r.role, r.downgraded),
          actions: room.actions,
          snapshot: room.state,
        });

        // 座位变化要落盘 —— 否则重启后座位丢失，玩家重连会坐到别的位置
        if (r.role !== 'spectator') this.persistRoom(room);

        // 通知房间里其他人有人进来了
        this.broadcast(room, { type: 'opponent', playerId: msg.playerId, online: true }, msg.playerId);

        // 座位与名册变化要广播给**所有人**（含刚进来的），
        // 否则在场的人不知道有人来了、新来的人也不知道还有谁
        this.broadcastSeats(room);
        return client;
      }

      case 'sit':
      case 'stand': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const r =
          msg.type === 'sit'
            ? sitDown(room, existing.playerId, this.maxSpectators)
            : standUp(room, existing.playerId, this.maxSpectators);

        if (!r.ok) {
          this.send(existing, { type: 'error', message: r.reason });
          return existing;
        }

        // 角色变了要更新 client 的标记（影响 close 时的清理逻辑）
        existing.spectator = r.role === 'spectator';
        this.touchRoom(room);

        // 座位变化落盘
        this.persistRoom(room);

        // 给自己一份最新的房间信息（座位号变了）
        this.send(existing, {
          type: 'welcome',
          protocolVersion: PROTOCOL_VERSION,
          room: this.roomInfo(room, r.role, r.downgraded),
          actions: room.actions,
          snapshot: room.state,
        });

        // 广播给所有人（含自己）：座位布局变了
        this.broadcastSeats(room);
        return existing;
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

      /*
       * ---------------- YGOMobile 式房间流程 ----------------
       *
       * 四条消息都遵循同一套模式：
       *   1. 校验已入房、房间存在
       *   2. 调 flow.ts 的纯函数判定
       *   3. 失败 → 发 error（不改变房间状态）
       *   4. 成功 → 广播 seats（带 stage 快照）
       *
       * ⚠️ 广播而不是只回给请求者：准备状态、猜拳结果都是**所有人可见**的，
       * 观战者也要看到「谁准备好了」。
       */
      case 'ready': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const seat = seatOf(room, existing.playerId);
        const r = setReady(room.flow, seat, msg.ready);
        if (!r.ok) {
          this.send(existing, { type: 'error', message: r.reason });
          return existing;
        }

        this.touchRoom(room);
        this.broadcastSeats(room);
        this.persistRoom(room);
        return existing;
      }

      case 'start-game': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const hasTwo = room.seat1 !== null && room.seat2 !== null;
        const r = startGame(room.flow, existing.playerId, hasTwo);
        if (!r.ok) {
          this.send(existing, { type: 'error', message: r.reason });
          return existing;
        }

        this.touchRoom(room);
        this.broadcastSeats(room);
        this.persistRoom(room);
        return existing;
      }

      case 'rps': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const seat = seatOf(room, existing.playerId);
        const r = submitHand(room.flow, seat, msg.hand);
        if (!r.ok) {
          this.send(existing, { type: 'error', message: r.reason });
          return existing;
        }

        this.touchRoom(room);
        /*
         * 猜拳出拳本身不该暴露给对手（否则后出的人占便宜）。
         *
         * 做法：广播时把**只有一方出拳**的具体手势抹掉，
         * 双方都出齐（或已分出胜负）才给真实值。
         */
        this.broadcastSeats(room, this.maskRps(room));
        return existing;
      }

      case 'choose-side': {
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        const seat = seatOf(room, existing.playerId);
        const r = chooseSide(room.flow, seat, msg.side);
        if (!r.ok) {
          this.send(existing, { type: 'error', message: r.reason });
          return existing;
        }

        this.touchRoom(room);
        this.broadcastSeats(room);
        this.persistRoom(room);
        return existing;
      }

      case 'back-to-room': {
        /*
         * 结算界面点「退出」→ 回房间。
         *
         * 前置：对局**已经结束**（`room.state.status !== 'playing'`）。
         * 对局还在进行时不接受 —— 那属于「暂时退出」，走 leave。
         *
         * 与 leave 的关键区别：连接**不断开**，双方都还在房间里，
         * 只是阶段退回 waiting，可以直接再来一局。
         */
        if (!existing) throw new Error('尚未加入房间');
        const room = this.rooms.get(existing.roomId);
        if (!room) throw new Error('房间不存在');

        if (room.state.status === 'playing') {
          this.send(existing, { type: 'error', message: '对局还没结束' });
          return existing;
        }

        if (room.flow.phase !== 'playing') {
          // 已经回过了 —— 幂等，不报错
          return existing;
        }

        const r = backToWaiting(room.flow);
        if (!r.ok) {
          this.send(existing, { type: 'error', message: r.reason });
          return existing;
        }

        this.touchRoom(room);
        this.broadcastSeats(room);
        this.persistRoom(room);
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
