import { _decorator, Component, Node, director, Canvas, UITransform, Camera, Color, view } from 'cc';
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

const DESIGN = {
  width: 750,
  height: 1334,
  /** 棋盘中心相对画布的偏移（面板在上，棋盘在下） */
  boardOffsetY: -120,
  /** 联机面板位置 */
  panelOffsetY: 480,
};

@ccclass('GameRoot')
export class GameRoot extends Component {
  private boardComponent: JiugongBoard | null = null;
  private netPanel: NetPanel | null = null;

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
    // 先把本节点挂进场景（由棋盘组件的 ensureCanvasAndCamera 再接管）
    const scene = director.getScene();
    if (scene && this.node.parent !== scene) {
      // 保持原位，但确保在场景树里
      this.node.parent = scene;
      this.node.layer = 33554432;
      const ui = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform);
      ui.setContentSize(DESIGN.width, DESIGN.height);
    }

    const boardNode = new Node('Board');
    boardNode.parent = this.node;
    boardNode.layer = 33554432;
    boardNode.setPosition(0, DESIGN.boardOffsetY, 0);

    this.boardComponent = boardNode.addComponent(JiugongBoard);
  }

  /** 创建联机面板并接线 */
  private buildNetPanel(): void {
    const panelNode = new Node('NetPanel');
    panelNode.parent = this.node;
    panelNode.layer = 33554432;
    panelNode.setPosition(0, DESIGN.panelOffsetY, 0);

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
