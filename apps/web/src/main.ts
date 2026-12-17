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
import { LocalRoom, LOCAL_PLAYER_ID } from './localRoom.js';
import { parseRoom } from './roomCode.js';
import type { ParsedRoom } from './roomCode.js';
import { parseSave } from '@jiugong/rules-core';
import type { Action } from '@jiugong/rules-core';
import { DIFFICULTIES } from '@jiugong/ai';
import type { Player } from '@jiugong/rules-core';

/**
 * 对局结束后停留多久再回房间（毫秒）。
 *
 * 太短：玩家看不清终局；太长：想立刻再开的人要干等。
 */
const GAME_OVER_RETURN_DELAY_MS = 1500;

/** 默认联机服务器地址（控件已不显示，但归档与默认值要用） */
const DEFAULT_SERVER_URL = 'ws://127.0.0.1:5181';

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

/**
 * 退出对局。
 *
 * 三种模式语义不同（需求明确要求）：
 *
 *   本地双人 / 人机 → **结束游戏**（这局作废，回加入表单）
 *   联机            → **暂时退出**（断开连接，房间保留 300 秒等你回来）
 *
 * 按钮文案跟着模式变，让用户点之前就知道会发生什么。
 */
const exitBtn = document.createElement('button');
exitBtn.id = 'exit-game';
exitBtn.type = 'button';
exitBtn.className = 'jg-btn jg-btn--exit';
exitBtn.textContent = '退出对局';
exitBtn.setAttribute('data-testid', 'exit-game');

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

/*
 * 控件区只保留**对局内**的操作（悔棋/导出/回放/历史）。
 *
 * 模式、AI 难度、服务器地址、房间号、昵称、观战 —— 全部搬进房间界面的
 * 加入表单，由**房间号**一处输入决定（BD / AI#N / 其他）。
 *
 * 保留 DOM 节点（下方代码仍在引用它们做状态同步），只是不挂到页面上。
 */
controls.append(
  seatBtn,
  exitBtn,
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
/**
 * 同步控件可见性。
 *
 * 现在控件区只剩对局内操作，模式相关的一律在加入表单里，
 * 这个函数只负责「哪些操作在当前状态下有意义」。
 */
function syncControlVisibility(): void {
  /*
   * ⚠️ 不能读 controller：这个函数在 controller 创建**之前**就会被调用
   * （控件区要在页面组装阶段就设好可见性），读它会在 TDZ 里抛错。
   *
   * 座位按钮的可见性改由 syncSeatButton() 管 —— 那个函数只在
   * controller 就绪后才被调用。
   */
  seatBtn.style.display = 'none';
  // 这些节点已不挂在页面上，保持隐藏即可
  modeSelect.style.display = 'none';
  aiSideSelect.style.display = 'none';
  difficultySelect.style.display = 'none';
  serverInput.style.display = 'none';
  roomInput.style.display = 'none';
  nameInput.style.display = 'none';
  spectatorWrap.style.display = 'none';
}

syncControlVisibility();

/*
 * ==================================================================
 * 两个互斥的界面（参考 YGOMobile）
 * ==================================================================
 *
 * 之前是把大厅卡片叠在棋盘上方，这样「房间」和「对局」混在一个页面里，
 * 分不清自己到底是在等人还是在打牌。改成两个独立容器，同一时刻只显示一个：
 *
 *   screenHome  加入房间表单 / 房间内座位列表（waiting、rps）
 *   screenGame  棋盘 + 状态条 + 日志（playing，以及所有本地模式）
 *
 * 切换由 syncScreen() 统一决定，不允许各改各的。
 */
const screenHome = document.createElement('section');
screenHome.className = 'jg-screen jg-screen--home';
screenHome.setAttribute('data-testid', 'screen-home');
app.append(screenHome);

const screenGame = document.createElement('section');
screenGame.className = 'jg-screen jg-screen--game';
screenGame.setAttribute('data-testid', 'screen-game');
app.append(screenGame);

// 控件区只属于「游戏界面」—— 房间界面有自己的表单
screenGame.append(controls);

/** 房间界面里的容器（大厅组件挂在这里） */
const lobbyHost = document.createElement('div');
lobbyHost.className = 'jg-lobby-host';
screenHome.append(lobbyHost);

// ---------- 棋盘容器（视图渲染时只清这个）----------
const boardHost = document.createElement('div');
boardHost.className = 'jg-host';
screenGame.append(boardHost);

const replayHost = document.createElement('div');
replayHost.className = 'jg-replay-host';
replayHost.style.display = 'none';
screenGame.append(replayHost);

/*
 * 归档面板挂在 **app 直属**，不挂 screenGame。
 *
 * 理由：归档/回放是两个界面都能打开的覆盖层 ——
 * 房间界面（等人时想翻历史对局）和游戏界面（下完想回看）都要能用。
 * 挂在 screenGame 里时，房间界面一显示它就被一起藏了
 * （元素存在、`toBeVisible()` 为 false，是这个 bug 的典型症状）。
 */
const archiveHost = document.createElement('div');
archiveHost.className = 'jg-archive-host';
archiveHost.style.display = 'none';
app.append(archiveHost);

/** 大厅实例（回调在下面接线，此时 controller 还没建） */
let lobby: RoomLobby | null = null;

const controller = new GameController(boardHost, {
  onStateChange: () => {
    syncUndoButton();
    syncSeatButton();
    syncGameOver();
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
  onLobbyChange: () => syncScreen(),
});

/*
 * ---------- 房间界面接线 ----------
 *
 * 建在 controller 之后：回调里要调 controller.getOnlineClient()。
 */
/** 房间界面的表单记住上一次填的值（重连时不用重打） */
const lastJoin = {
  serverUrl: serverInput.value,
  roomId: roomInput.value,
  name: nameInput.value,
  spectate: false,
};

lobby = new RoomLobby(lobbyHost, {
  onJoin: (opts) => {
    lastJoin.serverUrl = opts.serverUrl;
    lastJoin.roomId = opts.roomId;
    lastJoin.name = opts.name;
    lastJoin.spectate = opts.spectate;

    /*
     * 房间号决定一切：BD / AI#N / 其他。
     *
     * 这是本作唯一的模式入口 —— 没有模式下拉框。
     * 一份输入，一个答案，不存在「选联机却填了 BD」这种矛盾。
     */
    const info = parseRoom(opts.roomId);
    if (info.error) {
      showNotice(info.error, true);
      syncScreen();
      return;
    }
    parsed = info;

    /* ---------------- 本地（双人 / 人机） ---------------- */
    if (info.mode === 'local' || info.mode === 'ai') {
      localRoom = new LocalRoom({
        kind: info.mode,
        difficulty: info.difficulty,
        aiTakesCenter: info.aiTakesCenter,
      });

      /*
       * 本地房间不用连服务器，但要告诉 GameController 该用什么模式：
       *   local → pvp（同一台机器两人交替）
       *   ai    → pve（AI 执子方由猜拳结果决定，先给默认值）
       *
       * AI 占中心格时传 handicap，让初始局面预置那颗子。
       */
      controller.setLocalRoom({
        kind: info.mode,
        difficulty: info.difficulty ?? 'normal',
        aiPlayer: 2, // 占位：真正的执子方在猜拳选边后确定
        aiTakesCenter: info.aiTakesCenter,
      });

      syncControlVisibility();
      syncScreen();
      return;
    }

    /* ---------------- 联机 ---------------- */
    localRoom = null;

    /*
     * 把表单值写回底部控件。
     *
     * `readOptions()` 与 `syncScreen()` 都从这些 input 读值 ——
     * 不回写的话，房间号永远显示默认的 `room1`，
     * 而实际连的是用户填的那个房间，两边对不上。
     */
    serverInput.value = opts.serverUrl;
    roomInput.value = opts.roomId;
    nameInput.value = opts.name;
    spectatorCheck.checked = opts.spectate;

    modeSelect.value = 'online';
    syncControlVisibility();

    const err = controller.joinRoom({
      serverUrl: opts.serverUrl,
      roomId: opts.roomId,
      name: opts.name,
      spectate: opts.spectate,
    });
    if (err) {
      showNotice(err, true);
      return;
    }
    syncScreen();
  },
  onLeave: () => {
    /*
     * 离开房间 → 回加入表单。
     *
     * 本地房间与联机都要清：本地不连服务器，但 localRoom 得置空，
     * 否则 syncScreen 会一直认为「还在房里」。
     */
    localRoom = null;
    parsed = null;
    controller.disconnectOnline();
    syncScreen();
  },

  onSit: () => {
    // 本地房间座位恒满（两个座位都有人），不该走到这里
    if (localRoom) return;
    controller.getOnlineClient()?.sit();
    syncScreen();
  },

  onStand: () => {
    if (localRoom) return;
    controller.getOnlineClient()?.stand();
    syncScreen();
  },

  onBackToLocal: () => {
    // 「返回单机」= 回加入表单（不再有独立的单机模式）
    localRoom = null;
    parsed = null;
    controller.disconnectOnline();
    syncScreen();
  },

  onReady: (ready) => {
    if (localRoom) {
      localRoom.setReady(1, ready);
      syncScreen();
      return;
    }
    controller.getOnlineClient()?.setReady(ready);
  },

  onStart: () => {
    /* ---------------- 本地房间 ---------------- */
    if (localRoom) {
      const r = localRoom.start();
      if (!r.ok) {
        showNotice(r.reason, true);
        return;
      }

      if (r.phase === 'playing') {
        /*
         * 本地双人：不猜拳，直接开局。
         * 先后手默认 A（座位 1），由 LocalRoom.start() 定。
         */
        controller.startLocalGame(1);
      }
      // rps 阶段：只切界面，等猜拳
      syncScreen();
      return;
    }

    /* ---------------- 联机 ---------------- */
    controller.getOnlineClient()?.startGame();
  },

  onRps: (hand) => {
    if (localRoom) {
      const r = localRoom.submitHand(1, hand);
      if (!r.ok) {
        showNotice(r.reason, true);
        return;
      }

      /*
       * 人机局：AI 立刻出拳。
       *
       * 用固定序列而不是随机 —— 平局时重来一轮，逻辑简单且可预期。
       * 抽取基于本局步数，保证同一局重放时 AI 的选择一致。
       */
      if (localRoom.phase === 'rps' && localRoom.toStage().rps.seat2 === null) {
        const aiHand = pickAiHand();
        localRoom.submitHand(2, aiHand);
      }

      /*
       * AI 赢了猜拳 → **它自己选边**。
       *
       * 联机时选边是「等对方点按钮」；本地人机局里没有对方，
       * 不自动选的话界面会停在「等对方选先后手…」永远卡住。
       *
       * AI 固定选先手（它赢了这个权利，也符合「赢家想先走」的直觉）。
       */
      const st = localRoom.toStage();
      if (localRoom.phase === 'rps' && st.rps.winner === 2) {
        localRoom.chooseSide(2, 'first');
        syncScreen();
        controller.startLocalGame(localRoom.toStage().firstPlayer ?? 1);
        return;
      }

      syncScreen();
      return;
    }

    controller.getOnlineClient()?.sendRps(hand);
  },

  onChooseSide: (side) => {
    if (localRoom) {
      const r = localRoom.chooseSide(1, side);
      if (!r.ok) {
        showNotice(r.reason, true);
        return;
      }
      const stage = localRoom.toStage();
      const first = stage.firstPlayer ?? 1;
      controller.startLocalGame(first);
      syncScreen();
      return;
    }

    controller.getOnlineClient()?.chooseSide(side);
  },
});

/**
 * AI 猜拳出什么。
 *
 * 用「按轮次轮换」而不是 Math.random：
 * 同一局重放时结果一致（确定性），调试时也好复现。
 */
let rpsRounds = 0;
function pickAiHand(): 'rock' | 'scissors' | 'paper' {
  const seq = ['rock', 'paper', 'scissors'] as const;
  const h = seq[rpsRounds % seq.length]!;
  rpsRounds++;
  return h;
}

/**
 * 决定当前该显示哪个界面。
 *
 * 判定顺序（先到先得）：
 *
 *   1. 非联机模式（双人 / 人机）→ **始终游戏界面**，房间概念不适用
 *   2. 联机但还没连上 / 没收到 stage → **房间界面**（显示加入表单）
 *   3. 联机且 phase !== 'playing' → **房间界面**
 *   4. 联机且 phase === 'playing' → **游戏界面**
 *
 * 为什么不让两边各自 setVisible：两处判断早晚会不一致，
 * 出现「两个界面同时显示」或「都不显示」的空白页。
 * 统一由这一个函数算，其他地方只调它。
 */
/**
 * 当前房间。
 *
 * 三个来源：
 *   - 服务器（联机）
 *   - LocalRoom（本地双人 / 人机）
 *   - null（还没进房 → 显示加入表单）
 */
let parsed: ParsedRoom | null = null;
let localRoom: LocalRoom | null = null;

/**
 * 决定当前该显示哪个界面。
 *
 * 判定顺序（先到先得）：
 *
 *   1. 还没进房           → 房间界面（加入表单）
 *   2. 房间阶段 ≠ playing → 房间界面（座位 / 猜拳）
 *   3. 房间阶段 = playing → 游戏界面（棋盘）
 *
 * 「进没进房」对三种模式是同一件事：
 *   本地双人 → localRoom 非空
 *   人机     → localRoom 非空
 *   联机     → 有 onlineClient 且收到过 stage
 */
/**
 * 一局打完后把房间退回「等待开始」。
 *
 * ## 为什么需要
 *
 * `LocalRoom` 的 `phase` 只有在「点开始」时才会变成 `playing`，
 * 对局自然结束时没人把它改回 `waiting` —— 结果就是：
 *
 *   棋盘上出现「A 获胜」，但界面停在棋盘，房间回不去，
 *   想再打一局只能退出重进。
 *
 * ## 两种模式的处理
 *
 *   本地双人 / 人机 → 把 `LocalRoom` 复位到 `waiting`，回到房间界面，
 *                     两人（或你和 AI）已准备，可以立刻再开
 *   联机            → 不动房间（服务器权威），只在棋盘上停留，
 *                     由服务器 / 玩家决定下一步
 *
 * ## 为什么要等一小会儿
 *
 * 对局刚结束时立刻切回房间，玩家来不及看清「谁赢了」。
 * 留 1.5 秒让终局状态可见，再回房间。
 */
let gameOverTimer: number | null = null;

function syncGameOver(): void {
  // 只处理本地房间 —— 联机由服务器管
  if (!localRoom) {
    if (gameOverTimer !== null) {
      window.clearTimeout(gameOverTimer);
      gameOverTimer = null;
    }
    return;
  }

  const status = controller.getState().status;
  const finished = status !== 'playing';

  if (!finished) {
    // 还没结束（或已重开）—— 清掉待处理的回退
    if (gameOverTimer !== null) {
      window.clearTimeout(gameOverTimer);
      gameOverTimer = null;
    }
    return;
  }

  // 已结束且还在 playing 阶段 → 安排回退（只安排一次）
  if (localRoom.phase !== 'playing') return;
  if (gameOverTimer !== null) return;

  gameOverTimer = window.setTimeout(() => {
    gameOverTimer = null;
    if (!localRoom) return;
    if (controller.getState().status === 'playing') return;
    if (localRoom.phase !== 'playing') return;

    /*
     * 退回等待：`reset()` 会把准备状态也复位
     * （本地双人 → 两人都准备；人机 → 只有 AI 准备），
     * 正好是「可以立刻再开一局」的状态。
     */
    localRoom.reset();
    syncScreen();
    showNotice('本局结束 —— 可以再来一局');
  }, GAME_OVER_RETURN_DELAY_MS);
}

/**
 * 退出按钮的文案与可见性。
 *
 * 不同模式的「退出」后果不同，文案必须说清楚 ——
 * 否则用户以为是「结束」，结果只是「暂时离开」，或者反过来。
 */
function syncExitButton(): void {
  const online = controller.getMode() === 'online';
  const stage = controller.getStage();
  const playing = localRoom
    ? localRoom.phase === 'playing'
    : stage?.phase === 'playing';

  // 只在**对局中**显示 —— 房间里已经有「离开」按钮了
  exitBtn.style.display = playing ? '' : 'none';

  if (!playing) return;

  if (localRoom) {
    exitBtn.textContent = '结束对局';
    exitBtn.title = '本局作废，回到加入房间';
  } else if (online) {
    exitBtn.textContent = '暂时退出';
    exitBtn.title = '房间保留 300 秒，期间可以回来接着打';
  } else {
    exitBtn.textContent = '结束对局';
    exitBtn.title = '本局作废，回到加入房间';
  }
}

function syncScreen(): void {
  /* ---------- 本地（双人 / 人机）---------- */
  if (localRoom) {
    if (localRoom.phase === 'playing') {
      showScreen('game');
      lobby?.setVisible(false);
      syncExitButton();
      return;
    }
    showScreen('home');
    lobby?.setVisible(true);
    lobby?.render({
      stage: localRoom.toStage(),
      connected: true,
      connStatus: 'connected',
      // 本地房间座位恒满、没有观战 —— 隐藏身份切换器
      hasFreeSeat: false,
      showIdentity: false,
      // 人机局：AI 赢了猜拳时由它自己选边（本地没有「对方」来点按钮）
      opponentIsAi: !localRoom.isLocal,
      role: 'seat1',
      myId: LOCAL_PLAYER_ID,
      seat1Name: localRoom.seat1Name,
      seat2Name: localRoom.seat2Name,
      spectatorNames: [],
      roomId: localRoom.isLocal ? 'BD' : (parsed?.raw ?? 'AI'),
    });
    return;
  }

  /* ---------- 联机 ---------- */
  const client = controller.getOnlineClient();
  const stage = controller.getStage();
  const status = controller.getOnlineStatus();

  /* 还没连上：显示加入房间表单 */
  if (!client || !stage) {
    showScreen('home');
    lobby?.setVisible(true);
    if (lobby) {
      lobby.render({
        // stage 缺失时给一份「占位」——表单不读 stage 的任何字段
        stage: {
          phase: 'waiting',
          hostId: null,
          seat1Ready: false,
          seat2Ready: false,
          rps: { seat1: null, seat2: null, winner: null, draw: false },
          firstPlayer: null,
        },
        connected: false,
        connStatus: status,
        serverUrl: lastJoin.serverUrl,
        roomIdInput: lastJoin.roomId,
        nameInput: lastJoin.name,
        spectate: lastJoin.spectate,
        role: 'spectator',
        myId: readOptions().playerId,
        seat1Name: null,
        seat2Name: null,
        spectatorNames: [],
        roomId: lastJoin.roomId,
      });
    }
    return;
  }

  /* 已连上但对局还没开始：房间内 */
  if (stage.phase !== 'playing') {
    showScreen('home');
    lobby?.setVisible(true);
    const names = controller.getSeatNames();
    lobby?.render({
      stage,
      connected: true,
      connStatus: status,
      hasFreeSeat: client.hasFreeSeat(),
      role: client.getRole() ?? 'spectator',
      myId: readOptions().playerId,
      seat1Name: names.seat1,
      seat2Name: names.seat2,
      spectatorNames: controller.getSpectatorNames(),
      roomId: readOptions().roomId,
    });
    return;
  }

  /* 对局中：棋盘 */
  showScreen('game');
  lobby?.setVisible(false);
  syncExitButton();
}

/** 切界面（同一时刻只有一个可见） */
function showScreen(which: 'home' | 'game'): void {
  const home = which === 'home';
  screenHome.hidden = !home;
  screenGame.hidden = home;
  app!.dataset['screen'] = which;

  /*
   * 切界面时同步退出按钮。
   *
   * 挂在这里而不是 syncScreen 的每个 return 前面 ——
   * 界面切换是唯一的收敛点，漏掉某个分支的概率最小。
   */
  syncExitButton();
}

// 初始同步
syncUndoButton();
syncSeatButton();
syncScreen();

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
    syncScreen();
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

/**
 * 退出对局。
 *
 * ## 三种模式，两种语义
 *
 * | 模式 | 语义 | 房间 |
 * |---|---|---|
 * | 本地双人 | **结束游戏** | 不存在房间，直接回表单 |
 * | 人机 | **结束游戏** | 同上 |
 * | 联机 | **暂时退出** | 房间保留 300 秒，期间可回来 |
 *
 * 「结束游戏」= 这局作废，成绩不保留，回加入表单重新开。
 * 「暂时退出」= 只是人走了，房间和对局都还在服务器上，等你回来。
 *
 * ## 为什么联机不直接销毁房间
 *
 * 玩家可能只是断网、切后台、或者临时有事。直接销毁等于判负 ——
 * 对手会莫名其妙赢一局。留 300 秒窗口，既给了回来的机会，
 * 又不会让空房间永远占着内存。
 */
exitBtn.addEventListener('click', () => {
  /* ---------------- 本地（双人 / 人机）---------------- */
  if (localRoom) {
    /*
     * 结束游戏：清掉本地房间状态，回加入表单。
     *
     * 对局状态本身不销毁 —— 用户可能还想「导出对局」留档，
     * 而且 controller.reset() 已经在「离开」路径里做过了。
     * 这里只负责把界面切回表单。
     */
    localRoom = null;
    parsed = null;
    controller.disconnectOnline();
    syncScreen();
    showNotice('对局已结束');
    return;
  }

  /* ---------------- 联机 ---------------- */
  const stage = controller.getStage();
  const client = controller.getOnlineClient();

  if (stage && stage.phase === 'playing') {
    /*
     * 联机退出分两种情况：
     *
     *   **对局已结束**（结算界面）→ 回房间，服务端把阶段退回 waiting，
     *                                 双方还在座位上，可以直接再来一局
     *   **对局进行中**            → 暂时退出，断开连接但房间保留 300 秒
     *
     * 用 `state.status` 判断而不是 `stage.phase`：
     * 对局结束后服务端的 flow.phase 仍是 'playing'（棋盘还在显示终局），
     * 真正「打完没打完」只有棋局状态知道。
     */
    const over = controller.getState().status !== 'playing';

    if (over && client) {
      /*
       * 结算界面点退出 → 回房间。
       *
       * 只发消息**不断连接**：房间、座位都保留，服务端广播新的 seats 之后
       * syncScreen() 会把界面切回房间（phase 变 waiting 了）。
       */
      client.backToRoom();
      syncScreen();
      showNotice('本局结束，已回到房间');
      return;
    }

    /*
     * 对局进行中：暂时退出，断开连接，房间留在服务器上。
     *
     * 注意**不要**调 controller.reset() —— 那会清掉本地对局状态，
     * 回来时虽然服务器会补发动作流，但界面会先闪一下空棋盘。
     */
    const roomId = readOptions().roomId;
    controller.disconnectOnline();
    localRoom = null;
    parsed = null;
    syncScreen();
    showNotice(
      `已暂时退出房间 ${roomId}，300 秒内回来可以接着打；超时房间关闭`,
    );
    return;
  }

  /* 其他情况（房间等待中 / 猜拳）—— 等同于「离开房间」 */
  localRoom = null;
  parsed = null;
  controller.disconnectOnline();
  syncScreen();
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
/**
 * 打开历史对局面板。
 *
 * @param overrideUrl 指定归档服务器（测试与「换服务器看归档」用）。
 *                    省略时用上次进房填的地址，再不行用默认。
 */
function openArchive(overrideUrl?: string): void {
  /*
   * 归档服务器地址来源：
   *   1. 联机进房时填的（存在 serverInput 里，即使控件已不显示）
   *   2. 本地房间 → 用默认地址（归档数据在服务器上，本地局也可能有存档）
   *
   * `serverInput` 已从页面上移除（模式与服务器都搬进加入表单），
   * 但它的 `value` 仍然是「上次填过的服务器」这一状态的载体。
   */
  /*
   * 显式传了 overrideUrl（哪怕是空串）就以它为准 ——
   * 空串代表「我要验没有地址时的提示」，不能被回落覆盖掉。
   */
  const serverUrl =
    overrideUrl !== undefined
      ? overrideUrl.trim()
      : serverInput.value.trim() || DEFAULT_SERVER_URL;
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
      openArchive: (url?: string) => void;
      closeArchive: () => void;
      setSpectator: (on: boolean) => void;
      /* 房间流程（YGOMobile 式） */
      getPhase: () => string | null;
      /** 待指定阶段：替占领者指定一个宫（测试与无障碍操作用） */
      designate: (player: number, board: number) => void;
      /** 对局结束后回房间（结算界面） */
      backToRoom: () => void;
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
  /*
   * 房间阶段读取要**优先看本地房间**。
   *
   * 本地（双人/人机）不走服务器，stage 在 LocalRoom 里；
   * 只看 controller.getPhase() 会永远拿到 null。
   */
  getPhase: () => localRoom?.phase ?? controller.getPhase(),
  /*
   * 待指定阶段的指定权。
   *
   * 界面上是「点宫容器」，但测试与无障碍场景用 API 更稳 ——
   * DOM 选择器会随布局变化失效。
   */
  designate: (player: number, board: number) => {
    controller.designateBoard(player as Player, board as never);
  },
  backToRoom: () => {
    controller.getOnlineClient()?.backToRoom();
    syncScreen();
  },
  getStage: () => localRoom?.toStage() ?? controller.getStage(),
  setReady: (v: boolean) => {
    if (localRoom) {
      localRoom.setReady(1, v);
      syncScreen();
      return;
    }
    controller.getOnlineClient()?.setReady(v);
  },
  startGame: () => {
    if (localRoom) {
      const r = localRoom.start();
      if (r.ok && r.phase === 'playing') controller.startLocalGame(1);
      syncScreen();
      return;
    }
    controller.getOnlineClient()?.startGame();
  },
  sendRps: (h: string) => {
    if (localRoom) {
      localRoom.submitHand(1, h as never);
      if (localRoom.phase === 'rps' && localRoom.toStage().rps.seat2 === null) {
        localRoom.submitHand(2, pickAiHand());
      }
      syncScreen();
      return;
    }
    controller.getOnlineClient()?.sendRps(h as never);
  },
  chooseSide: (s: string) => {
    if (localRoom) {
      const r = localRoom.chooseSide(1, s as never);
      if (r.ok) {
        controller.startLocalGame(localRoom.toStage().firstPlayer ?? 1);
      }
      syncScreen();
      return;
    }
    controller.getOnlineClient()?.chooseSide(s as never);
  },
  hasFreeSeat: () => controller.getOnlineClient()?.hasFreeSeat() ?? false,
  sit: () => controller.getOnlineClient()?.sit(),
  stand: () => controller.getOnlineClient()?.stand(),
  openArchive: (url?: string) => openArchive(url),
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
