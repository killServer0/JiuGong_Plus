import { _decorator, Component, Node, Label, Color, UITransform, Graphics, Camera, Canvas, view, Vec3, EventTouch, director } from 'cc';
import {
  createInitialState,
  applyAction,
  playableBoards,
  awaitingDesignation,
  isOver,
  decider,
} from './core/index';
import type { Action, BoardIndex, CellIndex, GameState, Player } from './core/index';
import { chooseAiMove, DIFFICULTIES } from './ai/index';
import type { Difficulty } from './ai/index';

const { ccclass } = _decorator;

/**
 * 九宫 Plus · Cocos 渲染层
 *
 * 架构约定（见 AGENTS.md）：
 *   - **规则判定全在 rules-core**，本文件不做任何规则判断
 *   - 本文件只做两件事：把 GameState 画出来、把点击变成 Action
 *
 * ⚠️ 设计决策：**整个棋盘由代码动态创建，不依赖场景里摆好的节点**。
 *
 * 原因：`.scene` 是编辑器序列化格式，`__id__` 引用、组件挂载都要精确匹配，
 * 手写极易出错（实测手写场景能编译但运行白屏）。改成代码创建后，
 * 场景只需要一个挂了这个组件的空节点，可维护性大幅提高。
 */

const LAYOUT = {
  /** 棋盘边长上限（实际按视口高度动态算，见 buildLayout） */
  boardSize: 620,
  boardGap: 14,
  cellGap: 3,
  padding: 14,
  subLineWidth: 2,
  markSize: 32,
  labelSize: 13,
  /** 画布逻辑分辨率（设计尺寸） */
  designWidth: 750,
  designHeight: 1000,
};

const COLOR = {
  surface: new Color(255, 253, 248, 255),
  ink: new Color(35, 32, 28, 255),
  muted: new Color(122, 115, 106, 255),
  lineSoft: new Color(185, 177, 164, 255),
  a: new Color(31, 111, 74, 255),
  b: new Color(160, 60, 47, 255),
  forced: new Color(232, 185, 60, 60),
};

/** 宫号 → 逻辑行列（0 基，左下起，行优先） */
function boardOrigin(board: number): { row: number; col: number } {
  const idx = board - 1;
  return { row: Math.floor(idx / 3), col: idx % 3 };
}

/** 格号 → 宫内逻辑行列（0 基，左下起，行优先） */
function cellOrigin(cell: number): { row: number; col: number } {
  const idx = cell - 1;
  return { row: Math.floor(idx / 3), col: idx % 3 };
}

@ccclass('JiugongBoard')
export class JiugongBoard extends Component {
  /** 当前局面（唯一真相来源） */
  private state: GameState = createInitialState();
  /** 动作历史 */
  private history: Action[] = [];

  /** 9 个宫的节点 */
  private boardNodes: Node[] = [];
  /** 格子中心（节点本地坐标，用于命中测试） */
  private cellCenters: { board: BoardIndex; cell: CellIndex; x: number; y: number }[] = [];

  /**
   * 联机委托（可选）。
   *
   * 非 null 时：
   *   - 点击不再本地 apply，转交给联机层提交，等服务器广播
   *   - 状态由 `applyRemoteState()` 推入
   *
   * 为什么不在本地预演：服务器权威。本地先改会导致两端不一致
   * （这是 Web 版已确立的约定，Cocos 版沿用同一套 OnlineClient）。
   */
  private netSubmit: ((action: Action) => boolean) | null = null;

  /** 是否处于观战（观战时不可落子） */
  private spectator = false;

  /**
   * 本局实际使用的棋盘边长。
   *
   * buildLayout 里按视口算出来存这里，render / handlePointer / hitTest
   * 都必须读它 —— 曾经多处直接读 LAYOUT.boardSize 常量，
   * 改成动态尺寸后渲染与命中判定会打架。
   */
  private boardSizePx = LAYOUT.boardSize;

  /* ---------------- AI 对手 ---------------- */

  /** AI 执哪一方（0 = 关闭 AI，单机双人） */
  private aiPlayer: Player | 0 = 0;

  /** AI 难度 */
  private aiDifficulty: Difficulty = DIFFICULTIES['normal']!;

  /** AI 思考中的标志（防重入） */
  private aiThinking = false;

  /** AI 落子延迟（毫秒）—— 太快会让玩家看不清发生了什么 */
  private aiDelayMs = 420;

  /** 原生 pointerdown 监听器（Cocos 事件系统收不到，改用 DOM） */
  private domHandler: ((ev: PointerEvent) => void) | null = null;

  private statusLabel: Label | null = null;
  private statusNode: Node | null = null;

  onLoad(): void {
    // 注意：不在这里建 UI —— 交给 start()，确保 Canvas 已就绪
  }

  onDestroy(): void {
    const canvasEl = document.getElementById('GameCanvas');
    if (canvasEl && this.domHandler) {
      canvasEl.removeEventListener('pointerdown', this.domHandler);
    }
  }

  start(): void {
    this.ensureCanvasAndCamera();
    this.buildLayout();
    this.render();
  }

  /**
   * 确保场景里有 Canvas 与 Camera。
   *
   * 因为场景是空的（只有挂本组件的节点），这里补齐渲染必需的两样东西。
   * 缺 Camera 会导致「引擎启动了但画面全黑」—— 这是踩过的坑。
   */
  private ensureCanvasAndCamera(): void {
    const scene = director.getScene();
    if (!scene) return;

    // 找现有 Canvas
    let canvasNode: Node | null = null;
    for (const child of scene.children) {
      if (child.getComponent(Canvas)) {
        canvasNode = child;
        break;
      }
    }

    /*
     * 没有 Canvas 就建一个。
     *
     * ⚠️ Canvas 的 UITransform 尺寸必须等于**实际可视区**，
     * 不能用固定的设计分辨率。
     *
     * 踩过的坑：这里曾写死 750×1334（设计尺寸），而实际屏幕是
     * 1280×720。Camera.orthoHeight 也按 1334/2 算，结果画面被
     * 按 750×1000 裁剪，屏幕上只剩中间一条竖条 —— 联机面板
     * （在可视区上方）完全看不见，像素扫描证实内容只在 x 417..862。
     */
    const vs = view.getVisibleSize();

    if (!canvasNode) {
      canvasNode = new Node('Canvas');
      canvasNode.parent = scene;
      canvasNode.layer = 33554432; // UI_2D
      const ui = canvasNode.addComponent(UITransform);
      ui.setContentSize(vs.width, vs.height);
      canvasNode.addComponent(Canvas);
    } else {
      // 已存在也要校正尺寸（场景里可能有旧的设计尺寸）
      const ui = canvasNode.getComponent(UITransform);
      if (ui) ui.setContentSize(vs.width, vs.height);
    }

    // 确保 Canvas 下有 Camera
    const canvas = canvasNode.getComponent(Canvas);
    let camNode: Node | null = null;
    for (const child of canvasNode.children) {
      if (child.getComponent(Camera)) {
        camNode = child;
        break;
      }
    }
    if (!camNode) {
      camNode = new Node('Camera');
      camNode.parent = canvasNode;
      camNode.layer = 1073741824; // DEFAULT
      camNode.setPosition(0, 0, 1000);
      const cam = camNode.addComponent(Camera);
      cam.projection = Camera.ProjectionType.ORTHO;
      cam.orthoHeight = vs.height / 2;
      cam.near = 0;
      cam.far = 2000;
      cam.clearFlags = Camera.ClearFlag.SOLID_COLOR;
      cam.clearColor = new Color(244, 241, 234, 255);
      cam.visibility = 1108344832;
    } else {
      const cam = camNode.getComponent(Camera)!;
      cam.clearColor = new Color(244, 241, 234, 255);
      cam.orthoHeight = vs.height / 2;
    }

    // 把本节点挂到 Canvas 下（若还没挂）
    if (this.node.parent !== canvasNode) {
      this.node.parent = canvasNode;
      this.node.layer = 33554432;
    }
    /*
     * 本节点的 UITransform：覆盖「状态条 + 棋盘 + 提示」的完整纵向范围。
     *
     * ⚠️ 锚点必须是中心 (0.5, 0.5)，否则子节点会整体偏移 ——
     * 实测锚点默认值不同会导致棋盘往右偏。
     */
    const selfUi = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform);
    selfUi.setAnchorPoint(0.5, 0.5);
    /*
     * 高度 = 棋盘 + 上方状态条（50）+ 下方提示（40）+ 余量。
     *
     * ⚠️ 必须用 boardSizePx 而不是常量，且不能凭感觉写 220 ——
     * 之前写 boardSizePx + 220，而棋盘实际只有约 490，导致节点包围盒
     * 比可见内容高出一大截，与面板的「不重叠」判定误报重叠。
     */
    selfUi.setContentSize(this.boardSizePx + LAYOUT.padding * 2, this.boardSizePx + 110);
  }

  /** 构建棋盘视觉结构（只做一次） */
  private buildLayout(): void {
    /*
     * 棋盘尺寸按视口高度动态算。
     *
     * ⚠️ 不能写死 620。桌面浏览器可视区只有 720 高，
     * 而 620 棋盘 + 上方状态条 + 下方提示 ≈ 820 —— 底部会被切掉。
     *
     * 取视口高度的 68%，留出状态条与提示的位置。
     */
    /*
     * 棋盘用固定上限 620，**不再按视口算**。
     *
     * 原因：GameRoot 已经对整棵子树做了 contentScale 缩放，
     * 这里再按视口算一次就是「双重缩放」—— 结果棋盘过小、
     * 而棋盘节点的 UITransform 仍是按大尺寸建的，底部越界。
     *
     * 缩放的责任只在 GameRoot 一处。
     */
    const boardSize = LAYOUT.boardSize;
    this.boardSizePx = boardSize;

    const { boardGap, padding } = LAYOUT;
    const inner = boardSize - padding * 2;
    const subSize = (inner - boardGap * 2) / 3;

    /*
     * ⚠️ 不要在这里 setPosition！
     *
     * 曾经写过 `this.node.setPosition(0, -30, 0)`，把 GameRoot 用比例算出的
     * 棋盘位置覆盖成固定 -30 —— 布局参数完全失效。
     *
     * 这是与 NetPanel 一模一样的错：
     * 「子组件在 build 里擅自重置父组件决定的位置」。
     * 位置归 GameRoot 管，组件只负责在自身坐标系里画内容。
     */

    // 背景板
    const bgNode = new Node('Bg');
    bgNode.parent = this.node;
    bgNode.layer = 33554432;
    const bgG = bgNode.addComponent(Graphics);
    bgG.fillColor = COLOR.surface;
    bgG.roundRect(-boardSize / 2, -boardSize / 2, boardSize, boardSize, 12);
    bgG.fill();

    this.boardNodes = [];
    this.cellCenters = [];

    for (let b = 1; b <= 9; b++) {
      const { row, col } = boardOrigin(b);
      const left = -inner / 2 + col * (subSize + boardGap);
      const bottom = -inner / 2 + row * (subSize + boardGap);

      const sub = new Node(`Board-${b}`);
      sub.parent = this.node;
      sub.layer = 33554432;
      sub.setPosition(left + subSize / 2, bottom + subSize / 2, 0);

      const g = sub.addComponent(Graphics);
      sub.addComponent(UITransform).setContentSize(subSize, subSize);

      // 记录格子中心
      const cellSize = (subSize - LAYOUT.cellGap * 2) / 3;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const cx = -subSize / 2 + c * (cellSize + LAYOUT.cellGap) + cellSize / 2;
          const cy = -subSize / 2 + r * (cellSize + LAYOUT.cellGap) + cellSize / 2;
          const cellNum = (r * 3 + c + 1) as CellIndex;
          this.cellCenters.push({
            board: b as BoardIndex,
            cell: cellNum,
            x: sub.position.x + cx,
            y: sub.position.y + cy,
          });
        }
      }

      // 宫编号
      const labelNode = new Node(`BoardLabel-${b}`);
      labelNode.parent = sub;
      labelNode.layer = 33554432;
      labelNode.setPosition(-subSize / 2 + 8, subSize / 2 - 8, 0);
      const label = labelNode.addComponent(Label);
      label.string = String(b);
      label.fontSize = LAYOUT.labelSize;
      label.color = COLOR.muted;
      label.horizontalAlign = Label.HorizontalAlign.LEFT;
      label.verticalAlign = Label.VerticalAlign.TOP;

      // 棋子层
      const marks = new Node('Marks');
      marks.parent = sub;
      marks.layer = 33554432;

      this.boardNodes.push(sub);
    }

    // 状态条
    this.statusNode = new Node('Status');
    this.statusNode.parent = this.node;
    this.statusNode.layer = 33554432;
    this.statusNode.setPosition(0, boardSize / 2 + 50, 0);
    this.statusLabel = this.statusNode.addComponent(Label);
    this.statusLabel.fontSize = 24;
    this.statusLabel.color = COLOR.ink;
    this.statusLabel.horizontalAlign = Label.HorizontalAlign.CENTER;

    // 提示条
    const hintNode = new Node('Hint');
    hintNode.parent = this.node;
    hintNode.layer = 33554432;
    hintNode.setPosition(0, -boardSize / 2 - 40, 0);
    const hint = hintNode.addComponent(Label);
    hint.string = '点击格子落子';
    hint.fontSize = 18;
    hint.color = COLOR.muted;

    /*
     * 输入监听：**直接挂原生 DOM 事件**，不走 Cocos 的 UI 事件系统。
     *
     * 为什么绕过 Cocos 事件：
     *   Cocos 的 TOUCH_END 需要节点矩形命中 + UI 层可见性等一堆条件，
     *   实测挂在 self / Canvas 上都收不到（onTouch 从未被调用）。
     *   原生 pointerdown 一定收得到，再用 view 把屏幕坐标转成 UI 坐标即可。
     *
     * 代价：需要在 onDestroy 里移除监听（否则热重载会叠加）。
     */
    const canvasEl = document.getElementById('GameCanvas');
    if (canvasEl) {
      this.domHandler = (ev: PointerEvent): void => {
        this.handlePointer(ev, canvasEl);
      };
      canvasEl.addEventListener('pointerdown', this.domHandler);
    } else {
    }
  }

  /**
   * 处理原生 pointerdown。
   *
   * 坐标转换：
   *   1. 从 canvas 的 CSS 像素 → canvas 内部像素（考虑缩放）
   *   2. 从 canvas 像素 → Cocos 的 UI 坐标（view 的 visibleSize 对齐）
   *   3. 从 UI 坐标 → 本节点本地坐标（UITransform.convertToNodeSpaceAR）
   */
  private handlePointer(ev: PointerEvent, canvasEl: HTMLCanvasElement): void {
    const rect = canvasEl.getBoundingClientRect();

    /*
     * 用**纯数学映射**，不走 Cocos 的坐标转换。
     *
     * 为什么不用 convertToNodeSpaceAR：
     *   实测它给出的本地坐标与我们画的棋盘对不上（画在 (0,0) 附近，
     *   换算出来却是 (640,390)），因为 Canvas 的 UITransform 尺寸、
     *   camera orthoHeight、node 的 position 三者共同影响，很难推断。
     *
     * 我们的棋盘是自己画的，尺寸已知 —— 直接按比例算最可靠：
     *   1. 屏幕归一化到 [0,1]
     *   2. 映射到棋盘矩形（居中，边长 = boardSize 相对设计尺寸的比例）
     *   3. 换算成宫 + 格
     */
    const nx = (ev.clientX - rect.left) / rect.width; // 0..1
    const ny = (ev.clientY - rect.top) / rect.height; // 0..1，左上为 0

    /*
     * 用 **Camera.worldToScreen()** 把棋盘中心换成屏幕像素坐标。
     *
     * 为什么不用 view.getVisibleSize() + worldPosition 手算：
     *   实测 boardWorld.y 是 Canvas 本地坐标（-30），
     *   而 visibleSize 是设计分辨率（720 高），两者直接混算会得到
     *   y=750 这种超出画布的点 —— 点击必然落空。
     *
     * Camera.worldToScreen 是引擎提供的正确换算，一步到位。
     */
    const vs = view.getVisibleSize();
    const boardPx = this.boardSizePx;

    const cam = this.findCamera();
    if (!cam) {
      // 拿不到相机就没法换算，保守返回
      return;
    }

    // 棋盘中心（世界坐标）→ 屏幕像素
    const centerScreen = cam.worldToScreen(this.node.worldPosition.clone());

    // 屏幕坐标是左下原点（Cocos 约定），转成左上原点
    const centerX = centerScreen.x;
    const centerY = vs.height - centerScreen.y;

    // 换算成 CSS 像素（画布可能被缩放显示）
    const scaleX = vs.width / canvasEl.width;
    const scaleY = vs.height / canvasEl.height;

    const clickX = (ev.clientX - rect.left) * (canvasEl.width / rect.width) * scaleX;
    const clickY = (ev.clientY - rect.top) * (canvasEl.height / rect.height) * scaleY;

    const xInBoard = clickX - (centerX - boardPx / 2);
    const yInBoard = clickY - (centerY - boardPx / 2);


    if (xInBoard < 0 || xInBoard > boardPx || yInBoard < 0 || yInBoard > boardPx) {
      return;
    }

    // 棋盘归一化 → 3x3 宫（注意：y 从顶部往下，而宫号是从左下起行优先）
    const pad = LAYOUT.padding;
    const inner = boardPx - pad * 2;
    const subSize = (inner - LAYOUT.boardGap * 2) / 3;

    const relX = xInBoard - pad;
    const relY = yInBoard - pad;
    if (relX < 0 || relY < 0 || relX > inner || relY > inner) {
      return;
    }

    const col = Math.min(2, Math.floor(relX / (subSize + LAYOUT.boardGap / 2)));
    // 从顶部往下数 → 转成从下往上（规则编号是左下起）
    const rowFromTop = Math.min(2, Math.floor(relY / (subSize + LAYOUT.boardGap / 2)));
    const rowFromBottom = 2 - rowFromTop;

    const boardNum = (rowFromBottom * 3 + col + 1) as BoardIndex;

    // 宫内的位置
    const inSubX = relX - col * (subSize + LAYOUT.boardGap);
    const inSubY = relY - rowFromTop * (subSize + LAYOUT.boardGap);

    const cellSize = (subSize - LAYOUT.cellGap * 2) / 3;
    if (inSubX < 0 || inSubX > subSize || inSubY < 0 || inSubY > subSize) {
      return;
    }

    const cellCol = Math.min(2, Math.floor(inSubX / (cellSize + LAYOUT.cellGap / 2)));
    const cellRowFromTop = Math.min(2, Math.floor(inSubY / (cellSize + LAYOUT.cellGap / 2)));
    const cellRowFromBottom = 2 - cellRowFromTop;
    const cellNum = (cellRowFromBottom * 3 + cellCol + 1) as CellIndex;

    // 观战时点击无效
    if (this.spectator) return;

    if (awaitingDesignation(this.state)) {
      this.submit({
        type: 'designate',
        player: this.state.chooser as Player,
        board: boardNum,
      });
      return;
    }

    this.submit({ type: 'drop', board: boardNum, cell: cellNum });
  }

  /** 找当前渲染相机（Canvas 下的 Camera 组件） */
  private findCamera(): { worldToScreen: (p: Vec3) => { x: number; y: number } } | null {
    const scene = director.getScene();
    if (!scene) return null;

    type N = { name?: string; children?: N[]; getComponent?: (n: string) => unknown };
    let cam: unknown = null;
    const walk = (n: N): void => {
      if (cam) return;
      const c = n.getComponent?.('cc.Camera');
      if (c) {
        cam = c;
        return;
      }
      for (const ch of n.children ?? []) walk(ch);
    };
    walk(scene as N);
    return cam as { worldToScreen: (p: Vec3) => { x: number; y: number } } | null;
  }

  /** 最近的格子中心 */
  private hitTest(x: number, y: number): { board: BoardIndex; cell: CellIndex } | null {
    let best: (typeof this.cellCenters)[number] | null = null;
    let bestDist = Infinity;
    for (const c of this.cellCenters) {
      const d = (c.x - x) ** 2 + (c.y - y) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = c;
      }
    }
    if (!best) return null;
    const cellPx = this.boardSizePx / 9;
    // 容差放宽到 1.5 倍格宽，先保证能命中
    if (bestDist > (cellPx * 1.5) ** 2) return null;
    return { board: best.board, cell: best.cell };
  }

  /**
   * 提交动作。
   *
   * - **联机模式**：转交给联机层，本地不改状态（等服务器广播）
   * - **单机模式**：直接调内核 applyAction
   */
  private submit(action: Action): void {
    /*
     * 联机委托返回 true 表示「已交给服务器」，本地不再执行。
     * 返回 false 说明**没连上 / 在观战** —— 此时要回退到本地执行，
     * 否则单机模式下点击会完全失效（踩过：GameRoot 装了委托但没连服务器）。
     */
    if (this.netSubmit && this.netSubmit(action)) {
      return;
    }

    try {
      const result = applyAction(this.state, action);
      this.state = result.state;
      this.history.push(action);
      this.render();
      this.scheduleAiMove();
    } catch {
      /* 内核拒绝，界面不变 */
    }
  }

  /* ---------------- AI 对手 ---------------- */

  /**
   * 开启 AI 对手。
   *
   * @param aiPlayer AI 执哪一方（1 或 2）
   * @param level 难度档（easy / normal / hard / expert）
   */
  enableAi(aiPlayer: Player, level: keyof typeof DIFFICULTIES = 'normal'): void {
    this.aiPlayer = aiPlayer;
    this.aiDifficulty = DIFFICULTIES[level]!;
    this.scheduleAiMove();
  }

  /** 关闭 AI（回到单机双人） */
  disableAi(): void {
    this.aiPlayer = 0;
    this.aiThinking = false;
  }

  /** AI 是否执这一方 */
  private aiOwns(player: Player): boolean {
    return this.aiPlayer !== 0 && this.aiPlayer === player;
  }

  /**
   * 若轮到 AI，延迟一会儿后落子。
   *
   * ⚠️ 用 setTimeout 而不是立即执行：
   *   - 立即执行会让 AI 的动作和玩家的动作在同一帧，看不出先后
   *   - 延迟也给渲染一帧的时间，视觉上更自然
   *
   * ⚠️ 防重入：aiThinking 保证同一时刻只有一个 AI 任务在飞，
   *   否则玩家快速点击会堆积多个 AI 落子。
   */
  private scheduleAiMove(): void {
    if (this.aiPlayer === 0 || this.aiThinking) return;
    if (isOver(this.state)) return;
    if (this.netSubmit) return; // 联机模式不走本地 AI

    const who = decider(this.state);
    if (!this.aiOwns(who)) return;

    this.aiThinking = true;
    setTimeout(() => {
      this.aiThinking = false;

      // 延迟期间局面可能已变（玩家重开、联机接管等）
      if (this.aiPlayer === 0 || isOver(this.state) || this.netSubmit) return;
      const nowWho = decider(this.state);
      if (!this.aiOwns(nowWho)) return;

      const turn = chooseAiMove(this.state, this.aiPlayer as Player, this.aiDifficulty);
      if (!turn.action) return;

      try {
        const result = applyAction(this.state, turn.action);
        this.state = result.state;
        this.history.push(turn.action);
        this.render();
        // 递归：AI 可能连走两步（自己指定 + 自己落子）
        this.scheduleAiMove();
      } catch {
        /* 理论上不会：chooseAiMove 的动作一定合法 */
      }
    }, this.aiDelayMs);
  }

  /* ---------------- 联机接入 ---------------- */

  /**
   * 启用联机。
   *
   * @param submit 把动作交给 OnlineClient 的函数；返回 false 表示被本地拒绝（如观战）
   */
  enableOnline(submit: (action: Action) => boolean): void {
    this.netSubmit = submit;
  }

  /** 关闭联机，回到单机模式 */
  disableOnline(): void {
    this.netSubmit = null;
    this.spectator = false;
  }

  /** 设置观战状态（观战时点击无效） */
  setSpectator(on: boolean): void {
    this.spectator = on;
  }

  /**
   * 推入服务器下发的状态。
   *
   * ⚠️ 不做任何规则校验 —— 客户端复算校验由 OnlineClient 完成，
   * 到这里的状态已经是「自己复算过、与服务器快照一致」的。
   */
  applyRemoteState(state: GameState): void {
    this.state = state;
    // 联机接管后本地 AI 必须停手，否则会和服务器打架
    this.aiPlayer = 0;
    this.aiThinking = false;
    this.render();
  }

  /** 渲染当前状态 */
  private render(): void {
    /*
     * ⚠️ 必须用 this.boardSizePx，不能用 LAYOUT.boardSize 常量。
     *
     * 踩过的坑：buildLayout 已按视口动态算棋盘尺寸，但 render 还读常量 620，
     * 两者不一致 → 宫的边框与内部格线错位（截图上看得到线不在框上）。
     */
    const boardSize = this.boardSizePx;
    const { boardGap, padding } = LAYOUT;
    const inner = boardSize - padding * 2;
    const subSize = (inner - boardGap * 2) / 3;
    const cellSize = (subSize - LAYOUT.cellGap * 2) / 3;

    for (let b = 1; b <= 9; b++) {
      const sub = this.boardNodes[b - 1];
      if (!sub) continue;

      const owner = this.state.owners[b - 1] ?? 0;
      const isForced = this.state.forced === b && !isOver(this.state);

      // 重绘宫的边框与高亮
      const g = sub.getComponent(Graphics);
      if (g) {
        g.clear();

        if (isForced) {
          g.fillColor = COLOR.forced;
          g.rect(-subSize / 2, -subSize / 2, subSize, subSize);
          g.fill();
        }

        g.lineWidth = LAYOUT.subLineWidth;
        g.strokeColor = owner === 0 ? COLOR.lineSoft : owner === 1 ? COLOR.a : COLOR.b;
        g.rect(-subSize / 2, -subSize / 2, subSize, subSize);
        g.stroke();

        // 宫内 3x3 细线（独立 stroke，确保与边框不混在一起）
        g.lineWidth = 1;
        g.strokeColor = COLOR.lineSoft;
        const half = subSize / 2;
        for (let i = 1; i < 3; i++) {
          const off = -half + i * (cellSize + LAYOUT.cellGap);
          g.moveTo(off, -half);
          g.lineTo(off, half);
          g.moveTo(-half, off);
          g.lineTo(half, off);
        }
        g.stroke();
      }

      // 重画棋子
      const marks = sub.getChildByName('Marks');
      if (marks) {
        marks.removeAllChildren();
        for (let c = 1; c <= 9; c++) {
          const v = this.state.cells[(b - 1) * 9 + (c - 1)] ?? 0;
          if (v === 0) continue;

          const { row, col } = cellOrigin(c);
          const cx = -subSize / 2 + col * (cellSize + LAYOUT.cellGap) + cellSize / 2;
          const cy = -subSize / 2 + row * (cellSize + LAYOUT.cellGap) + cellSize / 2;

          const markNode = new Node(`M-${c}`);
          markNode.parent = marks;
          markNode.layer = 33554432;
          markNode.setPosition(cx, cy, 0);
          const lbl = markNode.addComponent(Label);
          lbl.string = v === 1 ? '✕' : '○';
          lbl.fontSize = LAYOUT.markSize;
          lbl.color = v === 1 ? COLOR.a : COLOR.b;
          lbl.isBold = true;
          lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
          lbl.verticalAlign = Label.VerticalAlign.CENTER;
        }
      }
    }

    this.renderStatus();
  }

  private renderStatus(): void {
    if (!this.statusLabel) return;
    const s = this.state;
    const who = (p: Player): string => (p === 1 ? 'A' : 'B');
    const parts: string[] = [];

    if (isOver(s)) {
      parts.push(s.status === 'draw' ? '和棋' : `${who(s.winner as Player)} 获胜`);
      const a = s.owners.filter((o) => o === 1).length;
      const b = s.owners.filter((o) => o === 2).length;
      parts.push(`占领 ${a} : ${b}`);
    } else if (awaitingDesignation(s)) {
      parts.push(`${who(s.chooser as Player)} 指定落点宫`);
    } else {
      parts.push(`${who(s.turn)} 落子`);
      if (s.forced !== 0) parts.push(`必须进入宫 ${s.forced}`);
    }

    this.statusLabel.string = parts.join(' · ');
  }

  /* ---------- 对外接口 ---------- */

  reset(): void {
    this.state = createInitialState();
    this.history = [];
    this.aiThinking = false;
    this.render();
    // 若 AI 执先手（A），重开后它要自己走第一手
    this.scheduleAiMove();
  }

  getState(): GameState {
    return this.state;
  }

  getHistory(): readonly Action[] {
    return this.history;
  }

  getPlayableBoards(): readonly BoardIndex[] {
    return playableBoards(this.state);
  }

  getDecider(): Player {
    return decider(this.state);
  }

  /** 供测试：格子数量 */
  getCellCount(): number {
    return this.cellCenters.length;
  }
}
