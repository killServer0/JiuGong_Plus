/**
 * 九宫 Plus · 端到端可用性验证
 *
 * 不是单元测试，而是**模拟真实运维与真实对战**：
 *   1. 起一个带持久化的真实服务器（独立目录）
 *   2. 两个玩家 + 一个观战者连上，走完一整局
 *   3. 关闭服务器 → 重启 → 验证对局恢复
 *   4. 归档被写入并被 HTTP 接口列出
 *   5. 清理临时目录
 *
 * 用法：npx tsx scripts/smoke.ts
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { applyAction } from '@jiugong/rules-core';
import type { Action, GameState } from '@jiugong/rules-core';
import { encode, decodeServer } from '@jiugong/protocol';
import type { ClientMessage, ServerMessage } from '@jiugong/protocol';
import { GameServer, FileRoomStore } from '@jiugong/server';

/** 结果收集 */
const results: { step: string; ok: boolean; detail: string }[] = [];
function check(step: string, ok: boolean, detail = ''): void {
  results.push({ step, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${step}${detail ? `  —  ${detail}` : ''}`);
}

/** 极简客户端 */
class Client {
  private readonly socket: WebSocket;
  readonly messages: ServerMessage[] = [];
  seat = -1;
  state: GameState | null = null;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw) => {
      const msg = decodeServer(raw.toString());
      this.messages.push(msg);
      if (msg.type === 'welcome') {
        this.seat = msg.room.yourSeat;
        this.state = msg.snapshot;
      }
      if (msg.type === 'state') this.state = msg.snapshot;
    });
  }

  async ready(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((r) => this.socket.on('open', () => r()));
  }

  send(msg: ClientMessage): void {
    this.socket.send(encode(msg));
  }

  async waitMessages(n: number, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (this.messages.length < n) {
      if (Date.now() - start > timeoutMs) throw new Error(`等消息超时（${this.messages.length}/${n}）`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  close(): void {
    this.socket.close();
  }
}

/** 起服务器 */
async function startServer(store: FileRoomStore | null, port = 0): Promise<{ server: GameServer; port: number; base: string; ws: string }> {
  const server = new GameServer(port, {
    ...(store ? { store } : {}),
    maxSpectators: 10,
    maxArchived: 50,
  });
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const p = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  return { server, port: p, base: `http://127.0.0.1:${p}`, ws: `ws://127.0.0.1:${p}` };
}

/** 走一步合法动作 */
function pickLegal(state: GameState): Action | null {
  // 有待指定则先指定
  if (state.chooser !== 0) {
    for (let b = 1; b <= 9; b++) {
      if (state.owners[b - 1] === 0) {
        return { type: 'designate', player: state.chooser as 1 | 2, board: b as never };
      }
    }
    return null;
  }

  const boards = state.forced !== 0 ? [state.forced] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (const b of boards) {
    for (let c = 1; c <= 9; c++) {
      if (state.cells[(b - 1) * 9 + (c - 1)] === 0) {
        const action: Action = { type: 'drop', board: b as never, cell: c as never };
        // 先试一下是否合法
        try {
          applyAction(state, action);
          return action;
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

async function main(): Promise<void> {
  console.log('═══ 九宫 Plus 端到端可用性验证 ═══\n');

  const dataDir = await mkdtemp(join(tmpdir(), 'jg-smoke-'));
  console.log(`临时数据目录：${dataDir}\n`);

  try {
    /* ---------- 1. 启动服务器 ---------- */
    console.log('【1】启动带持久化的服务器');
    const store = new FileRoomStore(dataDir);
    await store.init();
    let { server, port, base, ws } = await startServer(store);
    check('服务器启动', true, `端口 ${port}`);

    const health = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>;
    check('健康检查', health['ok'] === true, `persistent=${String(health['persistent'])}`);
    check('配置上限正确', health['maxSpectators'] === 10 && health['maxArchived'] === 50);

    /* ---------- 2. 三个客户端连上 ---------- */
    console.log('\n【2】两个玩家 + 一个观战者连上');
    const a = new Client(ws);
    const b = new Client(ws);
    const spec = new Client(ws);
    await a.ready();
    await b.ready();
    await spec.ready();

    a.send({ type: 'join', roomId: 'smoke', playerId: 'pa', name: '玩家A' });
    await a.waitMessages(1);
    b.send({ type: 'join', roomId: 'smoke', playerId: 'pb', name: '玩家B' });
    await b.waitMessages(1);
    spec.send({ type: 'join', roomId: 'smoke', playerId: 'ps', name: '观众', spectator: true });
    await spec.waitMessages(1);

    check('玩家A 入座 1', a.seat === 1);
    check('玩家B 入座 2', b.seat === 2);
    check('观战者座位为 0', spec.seat === 0);

    const summary1 = server.summary('smoke');
    check(
      '房间状态正确',
      summary1?.seat1 === 'pa' && summary1?.seat2 === 'pb' && summary1?.spectatorCount === 1,
      JSON.stringify(summary1),
    );

    /* ---------- 3. 走一整局 ---------- */
    console.log('\n【3】对局推进（直到分出胜负或走满）');
    let moves = 0;
    const MAX_MOVES = 220;

    for (let i = 0; i < MAX_MOVES; i++) {
      const cur = a.state;
      if (!cur || cur.status !== 'playing') break;

      const action = pickLegal(cur);
      if (!action) break;

      // 决策方是谁就由谁发
      const decider = cur.chooser !== 0 ? cur.chooser : cur.turn;
      const who = decider === 1 ? a : b;
      const before = who.messages.length;

      who.send({ type: 'action', roomId: 'smoke', seq: i, action });

      try {
        await who.waitMessages(before + 1, 3000);
      } catch {
        break;
      }
      // 等观战者也收到
      await new Promise((r) => setTimeout(r, 15));
      moves++;

      if (moves % 20 === 0) {
        console.log(`  …${moves} 步，局面 ${a.state?.status}，已落子 ${a.state?.moveCount}`);
      }
    }

    const finalState = a.state;
    check('对局推进', moves > 0, `共 ${moves} 步`);
    check('三方状态一致', 
      JSON.stringify(a.state) === JSON.stringify(b.state) &&
      JSON.stringify(a.state) === JSON.stringify(spec.state),
      `A=${a.state?.moveCount} B=${b.state?.moveCount} S=${spec.state?.moveCount}`,
    );
    console.log(`  终局状态：${finalState?.status}，步数 ${finalState?.moveCount}`);

    /* ---------- 4. 落盘验证 ---------- */
    console.log('\n【4】持久化验证');
    await new Promise((r) => setTimeout(r, 400)); // 等异步写盘

    const archived = await store.loadArchived();
    const live = await store.loadAll();
    const isFinished = finalState?.status !== 'playing';

    if (isFinished) {
      check('对局结束进归档', archived.length === 1, `${archived.length} 场`);
      check('进行中目录已清空', live.length === 0);
    } else {
      check('对局未结束留在 rooms/', live.length === 1);
    }

    /* ---------- 5. 归档 HTTP 接口 ---------- */
    console.log('\n【5】归档 HTTP 接口');
    const archList = (await (await fetch(`${base}/archive`)).json()) as {
      total: number;
      archives: { roomId: string; moveCount: number }[];
    };
    check(
      '归档可列出',
      isFinished ? archList.total === 1 : archList.total === 0,
      `total=${archList.total}`,
    );

    if (archList.total > 0) {
      const one = (await (await fetch(`${base}/archive/smoke`)).json()) as {
        ok: boolean;
        save: { actions: unknown[] };
      };
      check('单场可取出', one.ok && one.save.actions.length === moves);

      // 分页与筛选
      const paged = (await (await fetch(`${base}/archive?limit=1&offset=0`)).json()) as {
        archives: unknown[];
        hasMore: boolean;
      };
      check('分页参数生效', paged.archives.length === 1);

      const filtered = (await (await fetch(`${base}/archive?player=玩家A`)).json()) as {
        total: number;
      };
      check('筛选生效', typeof filtered.total === 'number', `total=${filtered.total}`);
    }

    /* ---------- 6. 重启恢复 ---------- */
    console.log('\n【6】重启恢复');
    a.close();
    b.close();
    spec.close();
    await server.close();
    await new Promise((r) => setTimeout(r, 300));

    const store2 = new FileRoomStore(dataDir);
    await store2.init();
    const restarted = await startServer(store2, port);
    server = restarted.server;

    const restored = server.summary('smoke');
    if (isFinished) {
      check('已结束的对局不恢复到内存', restored === null, '归档不参与恢复');
    } else {
      check(
        '进行中的对局恢复',
        restored !== null && restored.actionCount === moves,
        restored ? `actionCount=${restored.actionCount}` : '未恢复',
      );
    }

    const health2 = (await (await fetch(`${restarted.base}/health`)).json()) as Record<string, unknown>;
    check('重启后服务正常', health2['ok'] === true);

    /* ---------- 7. 观战上限 ---------- */
    console.log('\n【7】观战者上限（10 人）');
    const manySpecs: Client[] = [];
    for (let i = 0; i < 10; i++) {
      const c = new Client(restarted.ws);
      await c.ready();
      c.send({ type: 'join', roomId: 'cap-test', playerId: `s${i}`, name: `观众${i}`, spectator: true });
      await c.waitMessages(1);
      manySpecs.push(c);
    }
    check('10 个观战者都进来', server.summary('cap-test')?.spectatorCount === 10);

    const overflow = new Client(restarted.ws);
    await overflow.ready();
    overflow.send({ type: 'join', roomId: 'cap-test', playerId: 's10', name: '第11人', spectator: true });
    await overflow.waitMessages(1, 3000);
    const errMsg = overflow.messages.find((m) => m.type === 'error');
    check('第 11 个被拒', errMsg !== undefined && errMsg.type === 'error', errMsg?.type === 'error' ? errMsg.message : '');
    check('名册仍是 10 人', server.summary('cap-test')?.spectatorCount === 10);

    for (const c of manySpecs) c.close();
    overflow.close();

    /* ---------- 8. 归档删除 ---------- */
    console.log('\n【8】归档删除');
    if (isFinished) {
      const del = await fetch(`${restarted.base}/archive/smoke`, { method: 'DELETE' });
      check('删除归档', del.status === 200);
      const after = (await (await fetch(`${restarted.base}/archive`)).json()) as { total: number };
      check('删除后列表减少', after.total === 0);
    } else {
      const del = await fetch(`${restarted.base}/archive/smoke`, { method: 'DELETE' });
      // 未结束的对局应拒绝
      check('进行中的对局拒绝删除', del.status === 404 || del.status === 409, `status=${del.status}`);
    }

    await server.close();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }

  /* ---------- 汇总 ---------- */
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);

  console.log('\n═══ 汇总 ═══');
  console.log(`通过：${passed} / ${results.length}`);
  if (failed.length > 0) {
    console.log('\n失败项：');
    for (const f of failed) console.log(`  ✗ ${f.step}  ${f.detail}`);
    process.exit(1);
  }
  console.log('全部通过 ✓');
}

await main();
