/**
 * 九宫 Plus · Web 宿主 —— 入口
 */

import './style.css';
import './lobby.css';
import { GameController } from './view.js';
import { ReplayPlayer } from './replay.js';
import { ArchiveBrowser } from './archive.js';
import { initPwa } from './pwa.js';
import { RoomLobby } from './lobby.js';
import { parseSave } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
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

const exportBtn = document.createElement('button');
exportBtn.id = 'export';
exportBtn.type = 'button';
exportBtn.className = 'jg-btn';
exportBtn.textContent = '导出对局';
exportBtn.setAttribute('data-testid', 'export-game');

const importBtn = document.createElement('button');
importBtn.id = 'import';
importBtn.type = 'button';
importBtn.className = 'jg-btn';
importBtn.textContent = '导入对局';
importBtn.setAttribute('data-testid', 'import-game');

const undoBtn = document.createElement('button');
undoBtn.id = 'undo';
undoBtn.type = 'button';
undoBtn.className = 'jg-btn';
undoBtn.textContent = '悔棋';
undoBtn.setAttribute('data-testid', 'undo');

const replayBtn = document.createElement('button');
replayBtn.id = 'replay';
replayBtn.type = 'button';
replayBtn.className = 'jg-btn';
replayBtn.textContent = '回放本局';
replayBtn.setAttribute('data-testid', 'replay-open');

/** 观战模式：以旁观者身份加入房间（不占座位） */
const spectatorWrap = document.createElement('label');
spectatorWrap.className = 'jg-check';
spectatorWrap.setAttribute('data-testid', 'spectator-wrap');

const spectatorCheck = document.createElement('input');
spectatorCheck.type = 'checkbox';
spectatorCheck.id = 'spectator';
spectatorCheck.setAttribute('data-testid', 'spectator-toggle');
spectatorCheck.title = '不勾选表示想上桌；满座时会自动转观战';

const spectatorText = document.createElement('span');
spectatorText.textContent = '只想观战';

spectatorWrap.append(spectatorCheck, spectatorText);

const archiveBtn = document.createElement('button');
archiveBtn.id = 'archive';
archiveBtn.type = 'button';
archiveBtn.className = 'jg-btn';
archiveBtn.textContent = '历史对局';
archiveBtn.setAttribute('data-testid', 'archive-open');

/** 上桌 / 离桌（联机时可用） */
const seatBtn = document.createElement('button');
seatBtn.id = 'seat-toggle';
seatBtn.type = 'button';
seatBtn.className = 'jg-btn';
seatBtn.textContent = '上桌';
seatBtn.setAttribute('data-testid', 'seat-toggle');
seatBtn.style.display = 'none';

const replayFileBtn = document.createElement('button');
replayFileBtn.id = 'replay-file';
replayFileBtn.type = 'button';
replayFileBtn.className = 'jg-btn';
replayFileBtn.textContent = '打开存档回放';
replayFileBtn.setAttribute('data-testid', 'replay-open-file');

const importInput = document.createElement('input');
importInput.id = 'import-file';
importInput.type = 'file';
importInput.accept = '.json,application/json';
importInput.style.display = 'none';
importInput.setAttribute('data-testid', 'import-file');

/** 存档回放用的文件选择（与「导入对局」分开：回放不改动当前对局） */
const replayFileInput = document.createElement('input');
replayFileInput.type = 'file';
replayFileInput.accept = '.json,application/json';
replayFileInput.style.display = 'none';
replayFileInput.setAttribute('data-testid', 'replay-file-input');

controls.append(
  modeSelect,
  aiSideSelect,
  difficultySelect,
  serverInput,
  roomInput,
  nameInput,
  spectatorWrap,
  seatBtn,
  restartBtn,
  undoBtn,
  exportBtn,
  replayBtn,
  replayFileBtn,
  archiveBtn,
  importBtn,
  importInput,
  replayFileInput,
);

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
  // 观战只在联机模式有意义
  spectatorWrap.style.display = mode === 'online' ? '' : 'none';
}

syncControlVisibility();
app.append(controls);

// ---------- 棋盘容器（视图渲染时只清这个）----------
const boardHost = document.createElement('div');
boardHost.className = 'jg-host';
app.append(boardHost);

const replayHost = document.createElement('div');
replayHost.className = 'jg-replay-host';
replayHost.style.display = 'none';
app.append(replayHost);

const archiveHost = document.createElement('div');
archiveHost.className = 'jg-archive-host';
archiveHost.style.display = 'none';
app.append(archiveHost);

/*
 * ---------- 房间大厅（YGOMobile 式）----------
 *
 * 放在棋盘**之前**：联机时先进大厅，准备/猜拳完成才显示棋盘。
 * 顺序很重要 —— append 顺序决定 DOM 位置，大厅在上更符合直觉。
 */
const lobbyHost = document.createElement('div');
lobbyHost.className = 'jg-lobby-host';
lobbyHost.style.display = 'none';
app.insertBefore(lobbyHost, boardHost);

/** 大厅实例（回调在下面接线，此时 controller 还没建） */
let lobby: RoomLobby | null = null;

const controller = new GameController(boardHost, {
  onStateChange: () => {
    syncUndoButton();
    syncSeatButton();
  },
  onRoleChange: (role, downgraded) => {
    if (downgraded) {
      showNotice('座位已满，已自动转为观战。等人离桌后可以点「上桌」', true);
    } else if (role === 'spectator') {
      showNotice('已进入观战');
    } else {
      showNotice('已上桌');
    }
    syncSeatButton();
  },
  // 房间流程 / 座位 / 观战名册变化 → 重画大厅
  onLobbyChange: () => syncLobby(),
});

/*
 * ---------- 房间大厅接线 ----------
 *
 * 建在 controller 之后：回调里要调 controller.getOnlineClient()。
 */
lobby = new RoomLobby(lobbyHost, {
  onReady: (ready) => controller.getOnlineClient()?.setReady(ready),
  onStart: () => controller.getOnlineClient()?.startGame(),
  onRps: (hand) => controller.getOnlineClient()?.sendRps(hand),
  onChooseSide: (side) => controller.getOnlineClient()?.chooseSide(side),
});

/**
 * 按当前状态刷新大厅与棋盘可见性。
 *
 * 三条规则：
 *   1. 非联机模式 → 隐藏大厅，棋盘始终可见
 *   2. 联机但没 stage（还没收到） → 隐藏大厅
 *   3. 联机且 playing → 隐藏大厅，显示棋盘
 */
function syncLobby(): void {
  const online = controller.getMode() === 'online';
  const client = controller.getOnlineClient();
  const stage = controller.getStage();

  if (!online || !lobby) {
    lobby?.setVisible(false);
    return;
  }

  if (!stage) {
    // 刚连上还没收到快照：先不显示大厅，避免闪一下空壳
    lobby.setVisible(false);
    return;
  }

  const names = controller.getSeatNames();

  if (stage.phase === 'playing') {
    lobby.setVisible(false);
    return;
  }

  lobby.setVisible(true);
  lobby.render({
    stage,
    role: client?.getRole() ?? 'spectator',
    myId: readOptions().playerId,
    seat1Name: names.seat1,
    seat2Name: names.seat2,
    spectatorNames: controller.getSpectatorNames(),
    roomId: readOptions().roomId,
  });
}

// 初始同步一次按钮状态（此时 controller 已就绪）
syncUndoButton();
syncSeatButton();
syncLobby();

/** 读控件值 */
function readOptions() {
  return {
    mode: modeSelect.value === 'pve' ? ('pve' as const) : modeSelect.value === 'online' ? ('online' as const) : ('pvp' as const),
    aiPlayer: Number(aiSideSelect.value) as Player,
    difficulty: DIFFICULTIES[difficultySelect.value as keyof typeof DIFFICULTIES]!,
    serverUrl: serverInput.value.trim(),
    roomId: roomInput.value.trim(),
    playerId: nameInput.value.trim() || 'p-' + Math.random().toString(36).slice(2, 8),
    spectator: spectatorCheck.checked,
  };
}

// 控件变化 → 切模式并重开
for (const el of [
  modeSelect,
  aiSideSelect,
  difficultySelect,
  serverInput,
  roomInput,
  nameInput,
  spectatorCheck,
]) {
  el.addEventListener('change', () => {
    syncControlVisibility();
    controller.setOptions(readOptions());
  });
}

/**
 * 座位按钮：根据当前角色切换文案与行为。
 *
 * - 观战者 + 有空座 → 「上桌」
 * - 观战者 + 满座   → 「上桌」禁用（等别人离桌）
 * - 坐在座位上     → 「离桌」
 */
function syncSeatButton(): void {
  const client = controller.getOnlineClient();
  const online = controller.getMode() === 'online';

  if (!online || !client) {
    seatBtn.style.display = 'none';
    return;
  }

  seatBtn.style.display = '';
  const role = client.getRole();
  const isSeated = role === 'seat1' || role === 'seat2';

  if (isSeated) {
    seatBtn.textContent = '离桌';
    seatBtn.disabled = false;
    seatBtn.dataset['action'] = 'stand';
  } else {
    seatBtn.textContent = '上桌';
    seatBtn.disabled = !client.hasFreeSeat();
    seatBtn.dataset['action'] = 'sit';
  }
}

seatBtn.addEventListener('click', () => {
  const client = controller.getOnlineClient();
  if (!client) return;

  if (seatBtn.dataset['action'] === 'stand') {
    client.stand();
    showNotice('已离桌，转为观战');
  } else {
    client.sit();
    showNotice('正在上桌…');
  }
});

restartBtn.addEventListener('click', () => {
  controller.reset();
});

/** 悔棋：撤一步 */
undoBtn.addEventListener('click', () => {
  const undone = controller.undo(1);
  if (undone > 0) {
    showNotice(`已悔棋 ${undone} 步`);
  } else {
    showNotice(
      controller.getState().status === 'playing' ? '没有可悔的棋' : '本局已结束',
      true,
    );
  }
  syncUndoButton();
});

/** 导出：下载为 .json 文件 */
exportBtn.addEventListener('click', () => {
  const json = controller.exportGame();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = url;
  a.download = `jiugong-${stamp}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showNotice(`已导出 ${controller.getActionCount()} 步`);
});

/** 当前回放器（null = 未打开） */
let replayPlayer: ReplayPlayer | null = null;

/**
 * 打开回放面板。
 *
 * @param actions 要回放的动作序列
 * @param title   面板标题（区分「本局」与「存档」）
 */
function openReplay(actions: readonly Action[], title = '对局回放'): void {
  boardHost.style.display = 'none';
  replayHost.style.display = '';
  controls.style.display = 'none';

  replayPlayer = new ReplayPlayer(replayHost, {
    onClose: () => closeReplay(),
    title,
  });
  replayPlayer.load(actions);
}

/** 「回放本局」：需要至少走了一步 */
function openCurrentGameReplay(): void {
  const actions = controller.getActions();
  if (actions.length === 0) {
    showNotice('本局还没有落子，无法回放', true);
    return;
  }
  openReplay(actions, '本局回放');
}

/** 当前归档浏览器（null = 未打开） */
let archiveBrowser: ArchiveBrowser | null = null;

/** 打开历史对局：需要连上服务器才有归档 */
function openArchive(): void {
  const serverUrl = serverInput.value.trim();
  if (!serverUrl) {
    showNotice('请先填写服务器地址', true);
    return;
  }

  boardHost.style.display = 'none';
  replayHost.style.display = 'none';
  archiveHost.style.display = '';
  controls.style.display = 'none';

  archiveBrowser?.destroy();
  archiveBrowser = new ArchiveBrowser(archiveHost, serverUrl, {
    onClose: () => closeArchive(),
  });
  void archiveBrowser.refresh();
}

/** 关闭历史对局 */
function closeArchive(): void {
  archiveBrowser?.destroy();
  archiveBrowser = null;
  archiveHost.style.display = 'none';
  boardHost.style.display = '';
  controls.style.display = '';
}

archiveBtn.addEventListener('click', () => openArchive());

/** 关闭回放：恢复对局区 */
function closeReplay(): void {
  replayPlayer?.destroy();
  replayPlayer = null;
  replayHost.style.display = 'none';
  boardHost.style.display = '';
  controls.style.display = '';
}

replayBtn.addEventListener('click', () => openCurrentGameReplay());

/** 打开存档回放：只读存档、**不改动当前对局** */
replayFileBtn.addEventListener('click', () => {
  replayFileInput.value = '';
  replayFileInput.click();
});

replayFileInput.addEventListener('change', () => {
  const file = replayFileInput.files?.[0];
  if (!file) return;

  void file
    .text()
    .then((text) => {
      const result = parseSave(text);
      if (!result.ok) {
        showNotice(`存档无法回放：${result.reason}`, true);
        return;
      }
      openReplay(result.save.actions, `存档回放${file.name ? ' · ' + file.name : ''}`);
    })
    .catch((e: unknown) => {
      showNotice(`读取文件失败：${e instanceof Error ? e.message : String(e)}`, true);
    });
});

/** 导入：选文件 → 内核复算校验 → 恢复局面 */
importBtn.addEventListener('click', () => {
  importInput.value = '';
  importInput.click();
});

importInput.addEventListener('change', () => {
  const file = importInput.files?.[0];
  if (!file) return;

  void file
    .text()
    .then((text) => {
      const reason = controller.importGame(text);
      showNotice(reason === null ? '导入成功' : `导入失败：${reason}`, reason !== null);
    })
    .catch((e: unknown) => {
      showNotice(`读取文件失败：${e instanceof Error ? e.message : String(e)}`, true);
    });
});

/** 根据「有没有可悔的棋」更新按钮状态 */
function syncUndoButton(): void {
  undoBtn.disabled = !controller.canUndo();
}

/** 短暂提示条 —— 避免用 alert 打断测试与体验 */
let noticeTimer: number | null = null;
function showNotice(text: string, isError = false): void {
  let el = document.querySelector<HTMLDivElement>('.jg-notice');
  if (!el) {
    el = document.createElement('div');
    el.className = 'jg-notice';
    el.setAttribute('data-testid', 'notice');
    app?.append(el);
  }
  el.textContent = text;
  el.dataset['error'] = isError ? 'true' : 'false';
  el.classList.add('jg-notice--visible');

  if (noticeTimer !== null) window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    el?.classList.remove('jg-notice--visible');
    noticeTimer = null;
  }, 2600);
}

// 暴露给浏览器端测试用（Playwright 通过 window 读取状态）
declare global {
  interface Window {
    __jiugong: {
      getState: () => unknown;
      reset: () => void;
      isAiThinking: () => boolean;
      setMode: (mode: 'pvp' | 'pve' | 'online', difficulty?: string) => void;
      getOnlineStatus: () => string;
      exportGame: () => string;
      importGame: (json: string) => string | null;
      getActionCount: () => number;
      undo: (steps?: number) => number;
      canUndo: () => boolean;
      getOnlineClient: () => unknown;
      getActions: () => unknown[];
      openReplay: () => void;
      openReplayFromJson: (json: string) => string | null;
      isSpectating: () => boolean;
      getRole: () => string | null;
      hasFreeSeat: () => boolean;
      sit: () => void;
      stand: () => void;
      openArchive: () => void;
      closeArchive: () => void;
      setSpectator: (on: boolean) => void;
      /* 房间流程（YGOMobile 式） */
      getPhase: () => string | null;
      getStage: () => unknown;
      setReady: (v: boolean) => void;
      startGame: () => void;
      sendRps: (h: string) => void;
      chooseSide: (s: string) => void;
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
  exportGame: () => controller.exportGame(),
  importGame: (json) => controller.importGame(json),
  getActionCount: () => controller.getActionCount(),
  undo: (steps?: number) => controller.undo(steps),
  canUndo: () => controller.canUndo(),
  getOnlineClient: () => controller.getOnlineClient(),
  getActions: () => controller.getActions(),
  openReplay: () => openCurrentGameReplay(),
  isSpectating: () => controller.isSpectating(),
  getRole: () => controller.getOnlineClient()?.getRole() ?? null,
  getPhase: () => controller.getPhase(),
  getStage: () => controller.getStage(),
  setReady: (v: boolean) => controller.getOnlineClient()?.setReady(v),
  startGame: () => controller.getOnlineClient()?.startGame(),
  sendRps: (h: string) => controller.getOnlineClient()?.sendRps(h as never),
  chooseSide: (s: string) => controller.getOnlineClient()?.chooseSide(s as never),
  hasFreeSeat: () => controller.getOnlineClient()?.hasFreeSeat() ?? false,
  sit: () => controller.getOnlineClient()?.sit(),
  stand: () => controller.getOnlineClient()?.stand(),
  openArchive: () => openArchive(),
  closeArchive: () => closeArchive(),
  setSpectator: (on: boolean) => {
    spectatorCheck.checked = on;
  },
  openReplayFromJson: (json: string) => {
    const r = parseSave(json);
    if (!r.ok) return r.reason;
    openReplay(r.save.actions, '存档回放');
    return null;
  },
};

/*
 * PWA：注册 Service Worker、提供「安装到桌面」入口。
 *
 * 放在最后初始化 —— 它不影响游戏本身，
 * 即使注册失败（例如某些浏览器不支持）也不该阻塞主流程。
 */
const pwa = initPwa();

// 暴露给浏览器测试
(window.__jiugong as unknown as Record<string, unknown>)['pwa'] = {
  canInstall: () => pwa.canInstall(),
  promptInstall: () => pwa.promptInstall(),
};
