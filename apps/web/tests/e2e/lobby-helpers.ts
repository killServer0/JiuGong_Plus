import type { Page } from '@playwright/test';

/**
 * 联机测试的共用辅助。
 *
 * ## 为什么需要这个
 *
 * 房间流程改成了 YGOMobile 式三阶段：
 *
 *   waiting（等人 + 准备）→ rps（猜拳选先后手）→ playing（下棋）
 *
 * 在 `waiting` / `rps` 阶段**棋盘是隐藏的**（`setBoardVisible`），
 * 所以「连上就点格子」的旧测试会一直等不到元素、最后超时。
 *
 * 这些测试关心的是「连上之后能不能同步」，不关心房间流程本身，
 * 所以统一用这个辅助**快速穿过大厅**（猜拳直接用固定手势，让座位 1 赢）。
 */

/** 猜拳时座位 1 出石头 */
export const HAND_SEAT1 = 'rock';
/** 猜拳时座位 2 出剪刀（保证座位 1 赢，结果确定） */
export const HAND_SEAT2 = 'scissors';

/**
 * 穿过大厅：双方准备 → 房主开始 → 猜拳 → 座位 1 选先手。
 *
 * @param p1 座位 1 的页面
 * @param p2 座位 2 的页面（可省略 —— 单人流测试时不需要）
 *
 * ⚠️ 调用前两个页面必须都已 join 成功（`online-status` 含 connected）。
 */
export async function passLobby(p1: Page, p2?: Page): Promise<void> {
  // 等大厅出现（stage 已下发）
  await p1.getByTestId('lobby').waitFor({ state: 'visible', timeout: 15_000 });

  // 双方准备
  await p1.getByTestId('lobby-ready').click();
  await p1.waitForTimeout(250);
  if (p2) {
    await p2.getByTestId('lobby').waitFor({ state: 'visible', timeout: 15_000 });
    await p2.getByTestId('lobby-ready').click();
    await p1.waitForTimeout(350);
  }

  // 房主开始
  const start = p1.getByTestId('lobby-start');
  await start.waitFor({ state: 'visible', timeout: 10_000 });
  // 等按钮变可用（两个棋手都准备好了）
  await expectEnabled(start);
  await start.click();
  await p1.waitForTimeout(500);

  // 猜拳
  await p1.getByTestId(`rps-${HAND_SEAT1}`).click();
  await p1.waitForTimeout(250);
  if (p2) {
    await p2.getByTestId(`rps-${HAND_SEAT2}`).click();
    await p1.waitForTimeout(600);
  }

  // 座位 1 赢 → 选先手
  await p1.getByTestId('rps-first').click();
  await p1.waitForTimeout(600);

  // 等棋盘出现
  await p1.locator('.jg-host').waitFor({ state: 'visible', timeout: 10_000 });
  await p1.waitForTimeout(300);
}

/** 轮询等按钮可用（不引 expect 包，避免循环依赖） */
async function expectEnabled(locator: ReturnType<Page['getByTestId']>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await locator.isEnabled()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('「开始游戏」按钮一直不可用（两人都准备了吗？）');
}

/**
 * 进房（联机模式）。
 *
 * 只做「填表 + 连上」，不含大厅流程。
 */
export async function joinRoom(
  page: Page,
  serverUrl: string,
  roomId: string,
  name: string,
  spectate = false,
): Promise<void> {
  await page.getByTestId('server-input').fill(serverUrl);
  await page.getByTestId('room-input').fill(roomId);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(250);
  await page.getByTestId('spectator-toggle').setChecked(spectate);
  await page.waitForTimeout(300);

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const text = (await page.getByTestId('online-status').textContent()) ?? '';
    if (text.includes('connected')) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`连不上 ${serverUrl} / 房间 ${roomId}`);
}

/**
 * 通过**房间界面的加入表单**进房（当前版本的正确入口）。
 *
 * ## 为什么不能再用顶部工具栏
 *
 * 房间界面是独立页面：切到联机模式**不会自动连接**，
 * 必须先填表单再点「加入房间」。旧写法（填 server-input 再对 mode-select 触发 change）
 * 现在只会停在表单页，永远连不上。
 *
 * 等 `connected` 出现才返回 —— 调用方拿到返回时房间已进好。
 */
export async function joinByForm(
  page: Page,
  serverUrl: string,
  roomId: string,
  name: string,
  spectate = false,
): Promise<void> {
  // 先切到联机模式，界面才会变成「加入房间」表单
  await page.getByTestId('mode-select').selectOption('online');
  await page.waitForTimeout(300);

  // 表单出现（切模式后立即渲染）
  await page.getByTestId('join-submit').waitFor({ state: 'visible', timeout: 10_000 });

  await page.getByTestId('join-server').fill(serverUrl);
  await page.getByTestId('join-room').fill(roomId);
  await page.getByTestId('join-name').fill(name);

  if (spectate) {
    await page.getByTestId('join-spectate').check();
  }

  await page.getByTestId('join-submit').click();

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    // 连上后顶部状态条会显示 connected（它在游戏界面里，可能不可见但文本可读）
    const text = (await page.getByTestId('online-status').textContent().catch(() => '')) ?? '';
    if (text.includes('connected')) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`连不上 ${serverUrl} / 房间 ${roomId}（加入表单已提交）`);
}
