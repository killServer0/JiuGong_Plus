// 九宫 Plus · 跨语言差分测试配置
//
// TS 内核 vs Python 独立实现，逐手比对。
// 需要 Python 可用；不可用时测试自动 skip。

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/diff.test.ts'],
    testTimeout: 60_000,
  },
});
