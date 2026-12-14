/**
 * 九宫 Plus · Web 宿主 —— 入口
 */

import './style.css';
import { GameController } from './view.js';
import { DIFFICULTIES } from '@jiugong/ai';
import type { Player } from '@jiugong/rules-core';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app 容器');

// ---------- 控件区 ----------
const controls = document.createElement('div');
controls.className = 'jg-controls';

const modeSelect = document.createElement('select');
modeSelect.id = 'mode';
modeSelect.className = 'jg-select';
modeSelect.setAttribute('data-testid', 'mode-select');
modeSelect.setAttribute('aria-label', '对局模式');
for (const [value, label] of [
  ['pvp', '双人对战'],
  ['pve', '人机对战'],
  ['online', '联机对战'],
] as const) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = label;
  modeSelect.append(opt);
}

const aiSideSelect = document.createElement('select');
aiSideSelect.id = 'ai-side';
aiSideSelect.className = 'jg-select';
aiSideSelect.setAttribute('data-testid', 'ai-side-select');
aiSideSelect.setAttribute('aria-label', 'AI 执子');
for (const [value, label] of [
  ['2', 'AI 执 B（你先手）'],
  ['1', 'AI 执 A（AI 先手）'],
] as const) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = label;
  aiSideSelect.append(opt);
}

const difficultySelect = document.createElement('select');
difficultySelect.id = 'difficulty';
difficultySelect.className = 'jg-select';
difficultySelect.setAttribute('data-testid', 'difficulty-select');
difficultySelect.setAttribute('aria-label', 'AI 难度');
for (const key of ['easy', 'normal', 'hard', 'expert'] as const) {
  const opt = document.createElement('option');
  opt.value = key;
  opt.textContent = `难度：${DIFFICULTIES[key].name}`;
  difficultySelect.append(opt);
}
difficultySelect.value = 'normal';

const serverInput = document.createElement('input');
serverInput.id = 'server';
serverInput.className = 'jg-input';
serverInput.type = 'text';
serverInput.setAttribute('data-testid', 'server-input');
serverInput.setAttribute('aria-label', '联机服务器地址');
serverInput.value = 'ws://127.0.0.1:5181';
serverInput.placeholder = 'ws://…';

const roomInput = document.createElement('input');
roomInput.id = 'room';
roomInput.className = 'jg-input';
roomInput.type = 'text';
roomInput.setAttribute('data-testid', 'room-input');
roomInput.setAttribute('aria-label', '房间号');
roomInput.value = 'room1';
roomInput.placeholder = '房间号';

const nameInput = document.createElement('input');
nameInput.id = 'name';
nameInput.className = 'jg-input';
nameInput.type = 'text';
nameInput.setAttribute('data-testid', 'name-input');
nameInput.setAttribute('aria-label', '玩家名');
nameInput.value = '玩家' + Math.random().toString(36).slice(2, 6);
nameInput.placeholder = '玩家名';

const restartBtn = document.createElement('button');
restartBtn.id = 'restart';
restartBtn.type = 'button';
restartBtn.className = 'jg-btn';
restartBtn.textContent = '重新开始';
restartBtn.setAttribute('data-testid', 'restart');

controls.append(modeSelect, aiSideSelect, difficultySelect, serverInput, roomInput, nameInput, restartBtn);

/** 按模式显示/隐藏相关控件 —— 联机模式下没有 AI，隐藏以免误导 */
function syncControlVisibility(): void {
  const mode = modeSelect.value;
  const isPve = mode === 'pve';
  aiSideSelect.style.display = isPve ? '' : 'none';
  difficultySelect.style.display = isPve ? '' : 'none';
  // 联机相关输入框**始终显示** —— 用户要先填参数才能连上，
  // 若在非联机模式隐藏，就没法先填好再切模式。
  serverInput.style.display = '';
  roomInput.style.display = '';
  nameInput.style.display = '';
}

syncControlVisibility();
app.append(controls);

// ---------- 棋盘容器（视图渲染时只清这个）----------
const boardHost = document.createElement('div');
boardHost.className = 'jg-host';
app.append(boardHost);

const controller = new GameController(boardHost);

/** 读控件值 */
function readOptions() {
  return {
    mode: modeSelect.value === 'pve' ? ('pve' as const) : modeSelect.value === 'online' ? ('online' as const) : ('pvp' as const),
    aiPlayer: Number(aiSideSelect.value) as Player,
    difficulty: DIFFICULTIES[difficultySelect.value as keyof typeof DIFFICULTIES]!,
    serverUrl: serverInput.value.trim(),
    roomId: roomInput.value.trim(),
    playerId: nameInput.value.trim() || 'p-' + Math.random().toString(36).slice(2, 8),
  };
}

// 控件变化 → 切模式并重开
for (const el of [modeSelect, aiSideSelect, difficultySelect, serverInput, roomInput, nameInput]) {
  el.addEventListener('change', () => {
    syncControlVisibility();
    controller.setOptions(readOptions());
  });
}

restartBtn.addEventListener('click', () => {
  controller.reset();
});

// 暴露给浏览器端测试用（Playwright 通过 window 读取状态）
declare global {
  interface Window {
    __jiugong: {
      getState: () => unknown;
      reset: () => void;
      isAiThinking: () => boolean;
      setMode: (mode: 'pvp' | 'pve' | 'online', difficulty?: string) => void;
      getOnlineStatus: () => string;
    };
  }
}

window.__jiugong = {
  getState: () => controller.getState(),
  reset: () => controller.reset(),
  isAiThinking: () => controller.isAiThinking(),
  setMode: (mode, difficulty) => {
    modeSelect.value = mode;
    if (difficulty) difficultySelect.value = difficulty;
    controller.setOptions(readOptions());
  },
  getOnlineStatus: () => controller.getOnlineStatus(),
};
