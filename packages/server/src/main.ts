/**
 * 九宫 Plus · 联机服务器 —— 启动入口
 *
 * 用法：
 *   node --experimental-strip-types src/main.ts [端口]
 */

import { GameServer } from './server.js';

const port = Number(process.argv[2] ?? process.env['PORT'] ?? 5181);

const server = new GameServer(port);
await server.listen();

console.log(`九宫 Plus 联机服务器已启动：ws://127.0.0.1:${port}`);
console.log(`健康检查：http://127.0.0.1:${port}/health`);

const shutdown = async (): Promise<void> => {
  console.log('\n正在关闭…');
  await server.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
