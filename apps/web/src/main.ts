/**
 * 九宫 Plus · Web 宿主 —— 入口
 */

import './style.css';
import { GameController } from './view.js';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app 容器');

// 棋盘容器单独建，避免视图渲染时清掉页头
const boardHost = document.createElement('div');
boardHost.className = 'jg-host';
app.append(boardHost);

const controller = new GameController(boardHost);

// 重开按钮
const restart = document.querySelector<HTMLButtonElement>('#restart');
restart?.addEventListener('click', () => controller.reset());

// 暴露给浏览器端测试用（Playwright 通过 window 读取状态）
declare global {
  interface Window {
    __jiugong: {
      getState: () => unknown;
      reset: () => void;
    };
  }
}

window.__jiugong = {
  getState: () => controller.getState(),
  reset: () => controller.reset(),
};
