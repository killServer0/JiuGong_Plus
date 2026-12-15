import { defineConfig } from 'vitest/config';

/**
 * apps/web 的单元测试配置。
 *
 * ⚠️ 只测 `tests/unit/` 下的纯函数 —— `tests/e2e/` 归 Playwright，
 * 两者都在 tests/ 下，必须显式排除，否则 vitest 会尝试加载 `.spec.ts`
 * 里的 Playwright API 而报错。
 */
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'],
    environment: 'node',
  },
});
