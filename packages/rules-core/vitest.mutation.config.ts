// 九宫 Plus · 变异测试配置
//
// 只在 `pnpm test:mutation` 时启用：
// 临时改写源码 → 跑测试 → 断言有失败 → 还原源码。
// 与常规测试分开配置，避免污染 CI 主流程。

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/mutation.test.ts', 'tests/mutation-save.test.ts'],
    // 变异测试会串行读写 source 文件，必须关掉并发
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
