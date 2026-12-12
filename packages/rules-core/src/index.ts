/**
 * 九宫 Plus · 规则内核 —— 公共出口
 *
 * 宿主（Cocos / Web / 服务端）只需从这里 import。
 * 内核**零运行时依赖**，不 import 任何引擎 API。
 */

export * from './types.js';
export * from './engine.js';
export * from './replay.js';
export * from './rng.js';
