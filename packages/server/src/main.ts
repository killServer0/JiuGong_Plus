/**
 * 九宫 Plus · 联机服务器 —— 启动入口
 *
 * 用法：
 *   node --experimental-strip-types src/main.ts
 *   node --experimental-strip-types src/main.ts --port=5181 --maxSpectators=10
 *
 * 配置优先级：命令行 > 环境变量 > 配置文件 > 默认值。
 * 详见 `config.ts`。
 */

import { GameServer } from './server.js';
import { createStore, describeConfig, loadConfig } from './config.js';
import { FileRoomStore } from './store.js';

const result = loadConfig();
if (!result.ok) {
  console.error(`配置错误：${result.reason}`);
  console.error('用法示例：');
  console.error('  node src/main.ts --port=5181 --maxSpectators=10 --maxArchived=50');
  console.error('  PORT=5181 MAX_SPECTATORS=10 node src/main.ts');
  process.exit(1);
}

const config = result.config;
const store = createStore(config);

// 文件存储需要先建目录
if (store instanceof FileRoomStore) {
  await store.init();
}

const server = new GameServer(config.port, {
  store: store ?? undefined,
  maxSpectators: config.maxSpectators,
  maxArchived: config.maxArchived,
  trustProxy: config.trustProxy,
});

await server.listen();

// 端口为 0 时实际端口由系统分配，从 httpServer 里读回来
const addr = (server as unknown as { httpServer: { address: () => unknown } }).httpServer.address();
const actualPort = typeof addr === 'object' && addr ? (addr as { port: number }).port : config.port;

console.log('九宫 Plus 联机服务器已启动');
console.log('─'.repeat(40));
for (const line of describeConfig({ ...config, port: actualPort })) {
  console.log(line);
}
console.log('─'.repeat(40));
console.log(`WebSocket   : ws://127.0.0.1:${actualPort}`);
console.log(`健康检查    : http://127.0.0.1:${actualPort}/health`);
console.log(`归档列表    : http://127.0.0.1:${actualPort}/archive`);

const shutdown = async (): Promise<void> => {
  console.log('\n正在关闭…');
  await server.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
