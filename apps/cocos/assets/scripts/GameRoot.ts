import { _decorator, Component, Node, director, Canvas, UITransform, Camera, Color, view, Graphics } from 'cc';
import { JiugongBoard } from './JiugongBoard';
import { NetPanel } from './NetPanel';
import type { Action } from './core/index';

const { ccclass } = _decorator;

/**
 * 九宫 Plus · Cocos 应用入口
 *
 * 职责：**装配**棋盘与联机面板，并打通两者。
 *
 * 为什么要这层：
 *   - 棋盘不该知道「联机」的存在（它可以纯单机运作）
 *   - 联机面板不该直接操作棋盘内部
 *   - 由这个组件把「面板收到的状态」→ 棋盘、「棋盘的点击」→ 面板提交 接起来
 *
 * 与 Web 版 `GameController` 的角色对应。
 */

/**
 * 布局比例（相对可视区高度）。
 *
 * ⚠️ 不要写死像素偏移。
 *
 * 踩过的坑：曾经写 `panelOffsetY: 480`，但 Canvas 开了
 * alignCanvasWithScreen，实际可视区是屏幕尺寸（桌面 1280×720，
 * 半高仅 360）—— 480 直接跑到屏幕外，面板完全看不见。
 *
 * 用比例就没这个问题：手机上（竖屏高）和桌面上（宽屏矮）都能落对位置。
 */
/** 联机面板尺寸（与 NetPanel 内部的 SIZE 对应） */
const SIZE_PANEL_W = 700;
const SIZE_PANEL_H = 200;

const LAYOUT_RATIO = {
  /** 联机面板中心：可视区高度 32% 处（偏上） */
  panelY: 0.42,
  /** 棋盘中心：可视区高度 -18% 处（偏下） */
  boardY: -0.26,
  /**
   * 内容整体缩放。
   *
   * 棋盘 620px + 状态条 + 提示约 780px 高，而桌面浏览器可视区只有 720。
   * 按可视区高度动态缩，保证不越界。
   */
  minViewHeight: 1020,
};

@ccclass('GameRoot')
export class GameRoot extends Component {
  private boardComponent: JiugongBoard | null = null;
  private netPanel: NetPanel | null = null;

  /**
   * 内容缩放（按可视区高度算）。
   *
   * ⚠️ 必须是字段，不能只在 buildBoard 里 const。
   * 踩过的坑：`const contentScale` 定义在 buildBoard 里，
   * buildNetPanel 里引用同名变量拿到的是 undefined，
   * setScale(undefined, undefined, 1) 把整个面板缩成不可见 —— 找到这个 bug 花了很久。
   */
  private contentScale = 1;

  /** 面板与棋盘按缩放后尺寸算出的中心 Y（UI 坐标） */
  private panelCenterY = 0;
  private boardCenterY = 0;

  start(): void {
    this.buildBoard();
    this.buildNetPanel();
  }

  /**
   * 创建棋盘节点并挂 JiugongBoard。
   *
   * ⚠️ 顺序很重要：先把节点挂到场景树，再 addComponent，
   * 否则组件的 start() 可能在节点还没进场景时被调用，
   * 那时 director.getScene() 的 children 里还找不到它。
   */
  private buildBoard(): void {
    const vs = view.getVisibleSize();

    /*
     * 内容缩放到可视区内。
     *
     * 棋盘 620px + 上下留白约 160px = 780px，
     * 桌面浏览器可视区只有 720 —— 不缩就会上下截断（实测底部被切掉）。
     */
    /*
     * 缩放系数 = 可视高 / 内容总高。
     *
     * 内容 = 面板 200 + 棋盘节点（棋盘 + 状态条 + 提示）
     *      棋盘边长 = min(620, 视口高 × 0.68)，节点高 = 边长 + 110
     * 两者之间留 20px 间隙。
     *
     * ⚠️ 不要写死一个「大概的高度」（曾经写 1020，导致缩过头、上下都被裁）。
     */
    const boardPx = 620;  // 与 JiugongBoard 的 LAYOUT.boardSize 一致
    const contentH = 200 + (boardPx + 110) + 60;
    this.contentScale = Math.min(1, vs.height / contentH);
    const contentScale = this.contentScale;

    /*
     * ⚠️ 本节点必须挂到 **Canvas** 下，不能挂在 Scene 下！
     *
     * 踩过的坑（找了很久）：GameRoot 一直挂在 Scene 根，
     * 而 Canvas 是 Scene 的另一个子节点（与 GameRoot 平级）。
     * 于是 GameRoot 下的一切都不属于 Canvas 的渲染树 —— 棋盘能画是因为
     * JiugongBoard 自己把节点挪到了 Canvas 下，而 NetPanel 留在 GameRoot 下，
     * 结果就是「节点树里一切正常、activeInHierarchy=true，但屏幕上什么都没有」。
     *
     * 探针验证：同一个 Graphics 方块，挂 Canvas 下能画出 40000 个红像素，
     * 挂 GameRoot 下 0 个。
     */
    const scene = director.getScene();
    if (!scene) return;

    /*
     * 顺序很重要：Canvas 必须先存在，才能把本节点挂进去。
     *
     * 踩过的坑：原来只「找」现有 Canvas，但那时 JiugongBoard 还没跑，
     * Canvas 根本不存在，于是回退挂到 scene —— 之后 GameRoot 永远留在
     * Scene 根，其下所有 UI 都不在 Canvas 渲染树里（屏幕上完全不可见）。
     */
    let canvasNode = scene.children.find((c) => c.getComponent(Canvas)) ?? null;
    if (!canvasNode) {
      canvasNode = new Node('Canvas');
      canvasNode.parent = scene;
      canvasNode.layer = 33554432;
      canvasNode.addComponent(UITransform).setContentSize(view.getVisibleSize().width, view.getVisibleSize().height);
      canvasNode.addComponent(Canvas);
    }

    const target = canvasNode;

    if (this.node.parent !== target) {
      this.node.parent = target;
      this.node.layer = 33554432;
    }

    const ui = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform);
    ui.setContentSize(vs.width, vs.height);

    const boardNode = new Node('Board');
    boardNode.parent = this.node;
    boardNode.layer = 33554432;
    /*
     * 位置按「缩放后的实际尺寸」摆，不用固定比例。
     *
     * 踩过的坑：用比例（如 boardY = -0.22）摆位置时，缩放系数变化后
     * 比例不会跟着变，结果节点越界（实测 Board 底部超出 92px、
     * NetPanel 顶部超出 15px）。改成算出来的绝对坐标就稳了。
     */
    const boardH = (620 + 110) * this.contentScale;
    const panelH = 200 * this.contentScale;
    const gap = 12;

    // 总内容高，整体垂直居中
    const totalH = panelH + gap + boardH;
    const topEdge = Math.min(vs.height / 2, totalH / 2);

    this.panelCenterY = topEdge - panelH / 2;
    this.boardCenterY = this.panelCenterY - panelH / 2 - gap - boardH / 2;
    const boardCenterY = this.boardCenterY;

    boardNode.setPosition(0, boardCenterY, 0);
    boardNode.setScale(contentScale, contentScale, 1);

    this.boardComponent = boardNode.addComponent(JiugongBoard);
  }

  /** 创建联机面板并接线 */
  private buildNetPanel(): void {
    const vs = view.getVisibleSize();

    /*
     * 面板直接挂到 **Canvas** 下，而不是 GameRoot 下。
     *
     * 为什么：实测 Canvas 的直接子节点用 Graphics 画方块一定可见
     * （探针验证：400×100 方块，40000 个红像素），
     * 但挂在 GameRoot（2 层深）下的 Graphics 画不出来。
     * 挂在 Canvas 下是最浅的层级，避开这个坑。
     */
    const scene = director.getScene();
    const canvasNode = scene?.children.find((c) => c.getComponent(Canvas)) ?? this.node;

    const panelNode = new Node('NetPanel');
    panelNode.parent = canvasNode;
    panelNode.layer = 33554432;
    panelNode.setPosition(0, this.panelCenterY, 0);
    panelNode.setScale(this.contentScale, this.contentScale, 1);
    panelNode.addComponent(UITransform).setContentSize(SIZE_PANEL_W, SIZE_PANEL_H);

    this.netPanel = panelNode.addComponent(NetPanel);

    // 装配：面板 → 棋盘（状态推送）、棋盘 → 面板（动作提交）
    this.netPanel.init(panelNode, (state) => {
      this.boardComponent?.applyRemoteState(state);
      // 角色变化时棋盘要知道是否能落子
      this.boardComponent?.setSpectator(this.netPanel?.getRole() === 'spectator');
    });

    // 棋盘点击时，若已连接则走联机提交
    if (this.boardComponent) {
      this.boardComponent.enableOnline((action: Action) => {
        if (!this.netPanel || !this.netPanel.isConnected()) return false;
        if (this.netPanel.getRole() === 'spectator') return false;
        this.netPanel.submit(action);
        return true;
      });
    }

    this.exposeDebugApi();
  }

  /**
   * 暴露调试 API 给浏览器测试。
   *
   * 为什么需要：Cocos 的 EditBox 在自动化测试里输入文字很麻烦
   * （需要模拟输入法/键盘事件），直接调接口能更可靠地验证联机能力本身。
   */
  private exposeDebugApi(): void {
    const w = window as unknown as Record<string, unknown>;

    w['__cocosConnect'] = (url: string, room: string, name: string): void => {
      // 把参数写进输入框，再走正常连接流程
      this.netPanel?.setInputs(url, room, name);
      this.netPanel?.connectNow();
    };

    w['__cocosBoard'] = (): unknown => this.boardComponent?.getState() ?? null;
    w['__cocosRole'] = (): string => this.netPanel?.getRole() ?? 'none';
    w['__cocosSeat'] = (): string => (this.netPanel?.isConnected() ? 'connected' : 'offline');
    w['__cocosSit'] = (): void => this.netPanel?.sitNow();
    w['__cocosStand'] = (): void => this.netPanel?.standNow();
    w['__cocosSubmit'] = (action: unknown): boolean => this.netPanel?.submit(action) ?? false;

    // AI 对战
    w['__cocosEnableAi'] = (level?: string): void => {
      this.startAi(level as never);
    };
    w['__cocosDisableAi'] = (): void => {
      this.boardComponent?.disableAi();
    };
    w['__cocosGetState'] = (): unknown => this.boardComponent?.getState() ?? null;

    /**
     * 调试：在场景里画一个醒目的红色方块。
     *
     * 用来验证「Graphics 到底能不能画」—— 如果连这个方块都看不见，
     * 问题在渲染管线；如果能看见，问题在 NetPanel 的用法。
     */
    w['__cocosProbe'] = (): string => {
      const scene = director.getScene();
      if (!scene) return 'no scene';

      const canvas = scene.children.find((c) => c.getComponent(Canvas));
      if (!canvas) return 'no canvas';

      // 关键对照：一半挂 Canvas，一半挂 NetPanel
      const results: string[] = [];

      // A) 挂在 Canvas 下（已知可用，作为对照）
      const a = new Node('ProbeOnCanvas');
      a.parent = canvas;
      a.layer = 33554432;
      a.setPosition(-300, 0, 0);
      a.addComponent(UITransform).setContentSize(200, 80);
      const ga = a.addComponent(Graphics);
      ga.fillColor = new Color(220, 40, 40, 255);
      ga.rect(-100, -40, 200, 80);
      ga.fill();
      results.push('A(canvas) ok');

      // B) 挂在 NetPanel 节点下（要验证的目标）
      const netPanelNode = canvas.getChildByName
        ? canvas.getChildByName('NetPanel')
        : canvas.children.find((c) => c.name === 'NetPanel');
      if (netPanelNode) {
        const b = new Node('ProbeOnNetPanel');
        b.parent = netPanelNode;
        b.layer = 33554432;
        b.setPosition(300, 0, 0);
        b.addComponent(UITransform).setContentSize(200, 80);
        const gb = b.addComponent(Graphics);
        gb.fillColor = new Color(40, 90, 220, 255);
        gb.rect(-100, -40, 200, 80);
        gb.fill();
        results.push(`B(netpanel) ok, parent=${netPanelNode.name}`);
      } else {
        results.push('B: NetPanel 节点找不到');
      }

      return results.join(' | ');
    };
  }

  /**
   * 开启 AI 对战（玩家执 A，AI 执 B）。
   *
   * 顺手断开联机 —— 单机 AI 与联机不能同时开。
   */
  private startAi(level: 'easy' | 'normal' | 'hard' | 'expert' = 'normal'): void {
    this.netPanel?.disconnectNow();
    this.boardComponent?.disableOnline();
    this.boardComponent?.reset();
    this.boardComponent?.enableAi(2, level);
  }

  /** 供测试读取 */
  getBoard(): JiugongBoard | null {
    return this.boardComponent;
  }

  getNetPanel(): NetPanel | null {
    return this.netPanel;
  }
}
