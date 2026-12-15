/**
 * 九宫 Plus · 反向代理下的 IP 限流
 *
 * 实测过的真实问题：部署在 nginx / Caddy / Cloudflare 后面时，
 * `remoteAddress` 是**代理的** IP，所有客户端看起来都来自同一个地址。
 *
 * 后果：按 IP 限流会变成「全球共享 30 个连接」，直接把所有人锁在门外。
 *
 * 注意：这里的连接都**主动 join**，否则不会收到任何消息，
 * 测试只能靠超时判断，既慢又不准。
 */

import { describe, expect, it, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { encode, decodeServer } from '@jiugong/protocol';
import type { ServerMessage } from '@jiugong/protocol';
import { GameServer } from '../src/server.js';

let server: GameServer | null = null;

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

async function start(opts: { maxConnPerIp?: number; trustProxy?: boolean }): Promise<string> {
  server = new GameServer(0, opts);
  await server.listen();
  const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
  const port = typeof addr === 'object' && addr ? (addr as { port: number }).port : 0;
  return `ws://127.0.0.1:${port}`;
}

interface Conn {
  ws: WebSocket;
  /** 收到的全部消息 */
  messages: ServerMessage[];
  /** 等到 welcome 或 error（被限流） */
  outcome: Promise<'welcome' | 'error'>;
}

/** 连上并 join，返回结果 */
function connectAndJoin(
  url: string,
  playerId: string,
  headers?: Record<string, string>,
): Conn {
  const ws = new WebSocket(url, headers ? { headers } : undefined);
  const messages: ServerMessage[] = [];

  const outcome = new Promise<'welcome' | 'error'>((resolve) => {
    ws.on('open', () => {
      ws.send(encode({ type: 'join', roomId: 'proxy-room', playerId, role: 'spectate' }));
    });
    ws.on('message', (raw) => {
      const m = decodeServer(raw.toString());
      messages.push(m);
      if (m.type === 'welcome') resolve('welcome');
      if (m.type === 'error') resolve('error');
    });
    ws.on('error', () => resolve('error'));
    ws.on('close', () => resolve('error'));
    setTimeout(() => resolve('error'), 3000);
  });

  return { ws, messages, outcome };
}

describe('trustProxy 关闭（默认）', () => {
  it('忽略 X-Forwarded-For —— 伪造不同 IP 也共享同一限额', async () => {
    const url = await start({ maxConnPerIp: 2, trustProxy: false });

    const c1 = connectAndJoin(url, 'a', { 'x-forwarded-for': '1.1.1.1' });
    expect(await c1.outcome, '第一个应成功').toBe('welcome');

    const c2 = connectAndJoin(url, 'b', { 'x-forwarded-for': '2.2.2.2' });
    expect(await c2.outcome, '第二个应成功').toBe('welcome');

    // 第三个：XFF 又不同，但服务器不看 XFF，都算 127.0.0.1
    const c3 = connectAndJoin(url, 'c', { 'x-forwarded-for': '3.3.3.3' });
    expect(await c3.outcome, '第三个应被限流').toBe('error');

    for (const c of [c1, c2, c3]) c.ws.close();
  });
});

describe('trustProxy 开启', () => {
  it('按 X-Forwarded-For 区分客户端', async () => {
    const url = await start({ maxConnPerIp: 1, trustProxy: true });

    const conns: Conn[] = [];
    for (const [i, ip] of ['1.1.1.1', '2.2.2.2', '3.3.3.3'].entries()) {
      const c = connectAndJoin(url, `p${i}`, { 'x-forwarded-for': ip });
      expect(await c.outcome, `IP ${ip} 应能连上`).toBe('welcome');
      conns.push(c);
    }

    for (const c of conns) c.ws.close();
  });

  it('同一 XFF 的第二条连接被拒（上限 1）', async () => {
    const url = await start({ maxConnPerIp: 1, trustProxy: true });

    const c1 = connectAndJoin(url, 'a', { 'x-forwarded-for': '9.9.9.9' });
    expect(await c1.outcome).toBe('welcome');

    const c2 = connectAndJoin(url, 'b', { 'x-forwarded-for': '9.9.9.9' });
    expect(await c2.outcome, '同 IP 第二条应被拒').toBe('error');

    c1.ws.close();
    c2.ws.close();
  });

  it('多级代理的 XFF 取第一个（最初的客户端）', async () => {
    const url = await start({ maxConnPerIp: 1, trustProxy: true });

    const c1 = connectAndJoin(url, 'a', { 'x-forwarded-for': '5.5.5.5, 10.0.0.1' });
    expect(await c1.outcome).toBe('welcome');

    const c2 = connectAndJoin(url, 'b', { 'x-forwarded-for': '5.5.5.5, 10.0.0.2' });
    expect(await c2.outcome, '同一 client 经不同代理仍算同一 IP').toBe('error');

    c1.ws.close();
    c2.ws.close();
  });

  it('没有 XFF 时回退到 remoteAddress', async () => {
    const url = await start({ maxConnPerIp: 2, trustProxy: true });

    const c1 = connectAndJoin(url, 'a');
    expect(await c1.outcome).toBe('welcome');
    const c2 = connectAndJoin(url, 'b');
    expect(await c2.outcome).toBe('welcome');
    const c3 = connectAndJoin(url, 'c');
    expect(await c3.outcome, '无 XFF 时仍按 remoteAddress 限流').toBe('error');

    for (const c of [c1, c2, c3]) c.ws.close();
  });

  it('被限流时会收到明确原因而不是静默断开', async () => {
    const url = await start({ maxConnPerIp: 1, trustProxy: true });

    const c1 = connectAndJoin(url, 'a', { 'x-forwarded-for': '4.4.4.4' });
    await c1.outcome;

    const c2 = connectAndJoin(url, 'b', { 'x-forwarded-for': '4.4.4.4' });
    expect(await c2.outcome).toBe('error');

    const err = c2.messages.find((m) => m.type === 'error');
    expect(err, '应有 error 消息').toBeDefined();
    if (err?.type === 'error') {
      expect(err.message).toContain('上限');
    }

    c1.ws.close();
    c2.ws.close();
  });
});

describe('连接断开会归还名额', () => {
  it('断开后可以再连', async () => {
    const url = await start({ maxConnPerIp: 1, trustProxy: true });

    const c1 = connectAndJoin(url, 'a', { 'x-forwarded-for': '7.7.7.7' });
    expect(await c1.outcome).toBe('welcome');
    c1.ws.close();

    // 等 close 事件处理完
    await new Promise((r) => setTimeout(r, 400));

    const c2 = connectAndJoin(url, 'b', { 'x-forwarded-for': '7.7.7.7' });
    expect(await c2.outcome, '断开后再连应成功').toBe('welcome');

    c2.ws.close();
  });
});
