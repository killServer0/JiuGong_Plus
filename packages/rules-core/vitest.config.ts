import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.ts'],
    // 变异测试会改写源码，差分测试需要 Python —— 都不进常规流水线
    exclude: ['tests/mutation.test.ts', 'tests/mutation-save.test.ts', 'tests/diff.test.ts'],
  },
});
