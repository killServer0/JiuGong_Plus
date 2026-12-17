/**
 * 测试辅助：快速进入一局本地双人（BD）对局。
 *
 * ## 为什么需要
 *
 * 改成「所有对战一律经过房间」之后，页面一打开是**加入房间表单**，
 * 棋盘根本不存在。任何直接量棋盘几何 / 点格子的旧测试都会失败
 * （典型症状：元素找不到，或者 `getBoundingClientRect()` 全是 0）。
 *
 * 这些测试关心的是「棋盘长什么样、能不能下」，不关心房间流程，
 * 所以统一用这个函数**最快地穿过房间**：
 *
 *   BD 房间 → 两人默认已准备 → 点开始 → 直接进棋盘（不猜拳）
 *
 * ## 为什么用 BD 而不是别的
 *
 * BD 是唯一**不用猜拳**的模式 —— 少两步交互，测试更快更稳。
 */

import type { Page } from '@playwright/test';

/** 进入本地双人对局（BD 房间），返回时棋盘已可见可点 */
export async function enterLocalGame(page: Page): Promise<void> {
  // 表单出现（页面加载后立即渲染，但要等 React 式的挂载完成）
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });

  await page.getByTestId('join-room').fill('BD');
  await page.getByTestId('join-name').fill('测试');
  await page.waitForTimeout(150);

  await page.getByTestId('join-submit').click();
  await page.waitForTimeout(700);

  // 房间内：两人都已准备，直接点开始
  const start = page.getByTestId('lobby-start');
  await start.waitFor({ state: 'visible', timeout: 10_000 });

  // 等按钮可用（准备状态可能有一帧延迟）
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await start.isEnabled()) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await start.click();

  // BD 不猜拳，直接进棋盘
  await page.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(300);
}

/**
 * 进入人机对局（AI 房间）。
 *
 * @param roomCode `AI`（普通）或 `AI#N`
 * @param youFirst 你猜拳赢后选先手（true）还是后手（false）
 *
 * AI 第一轮固定出石头：你出布必赢。
 */
export async function enterAiGame(
  page: Page,
  roomCode = 'AI',
  youFirst = true,
): Promise<void> {
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 15_000 });
  await page.getByTestId('join-room').fill(roomCode);
  await page.getByTestId('join-name').fill('测试');
  await page.waitForTimeout(150);
  await page.getByTestId('join-submit').click();
  await page.waitForTimeout(800);

  // 准备（AI 已准备，你还没）
  await page.getByTestId('lobby-ready').click();
  await page.waitForTimeout(500);
  await page.getByTestId('lobby-start').click();
  await page.waitForTimeout(800);

  // 出布赢第一轮
  await page.getByTestId('rps-paper').click();
  await page.waitForTimeout(1000);

  // 你赢 → 选边；AI 赢 → 它会自动选完直接进对局
  const firstBtn = page.getByTestId('rps-first');
  if ((await firstBtn.count()) > 0) {
    await page.getByTestId(youFirst ? 'rps-first' : 'rps-second').click();
  }

  await page.locator('.jg-board').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(400);
}
