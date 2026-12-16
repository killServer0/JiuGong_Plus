import {
  _decorator,
  Component,
  Node,
  Label,
  Color,
  UITransform,
  Graphics,
  EditBox,
  Button,
  director,
  Canvas,
  view,
  Vec3,
} from 'cc';
import { OnlineClient } from './net/online';
import type { OnlineStatus } from './net/online';
import type { ClientMessage, RoomRole } from './net/protocol';
import type { GameState } from './core/index';

const { ccclass } = _decorator;

/**
 * 九宫 Plus · Cocos 联机控制面板
 *
 * 职责：
 *   - 提供「服务器地址 / 房间号 / 昵称」输入
 *   - 连接 / 断开
 *   - 显示角色（座位1 / 座位2 / 观战）与观战人数
 *   - 上桌 / 离桌
 *   - 把服务器下发的 GameState 转交给棋盘渲染
 *
 * ⚠️ 本组件不做任何规则判定 —— 那是棋盘与内核的事。
 * 它只负责「联机的壳」。
 *
 * 与 Web 版的对应关系：
 *   Web 版用 HTML 元素搭这套 UI，这里用 Cocos 的 EditBox / Button / Label。
 *   逻辑（OnlineClient 用法、状态机、重连）完全复用，是同一份代码。
 */

const SIZE = {
  panelWidth: 700,
  rowHeight: 56,
  gap: 10,
  btnWidth: 130,
  btnHeight: 48,
  inputWidth: 380,
};

const COL = {
  panelBg: new Color(255, 253, 248, 240),
  border: new Color(185, 177, 164, 255),
  ink: new Color(35, 32, 28, 255),
  muted: new Color(122, 115, 106, 255),
  ok: new Color(31, 111, 74, 255),
  warn: new Color(196, 132, 30, 255),
  err: new Color(160, 60, 47, 255),
  btnBg: new Color(245, 242, 235, 255),
  btnPrimary: new Color(61, 126, 184, 255),
};

/** 服务器地址 / 房间 / 昵称的默认值 */
const DEFAULTS = {
  server: 'ws://127.0.0.1:5181',
  room: 'room1',
  name: '',
};

@ccclass('NetPanel')
export class NetPanel extends Component {
  /** 棋盘组件（用于把状态推给它） */
  private board: Node | null = null;

  private client: OnlineClient | null = null;

  private serverBox: EditBox | null = null;
  private roomBox: EditBox | null = null;
  private nameBox: EditBox | null = null;

  private statusLabel: Label | null = null;
  private roleLabel: Label | null = null;
  private seatBtn: Button | null = null;
  private seatBtnLabel: Label | null = null;

  /** 当前角色 */
  private role: RoomRole = 'spectator';
  /** 是否已连接 */
  private connected = false;

  /** 状态变化回调（供棋盘订阅） */
  private onStateCb: ((state: GameState) => void) | null = null;

  /**
   * 初始化。
   *
   * @param boardNode 棋盘节点（需挂 JiugongBoard 组件，且暴露 applyRemoteState）
   */
  init(boardNode: Node, onState: (state: GameState) => void): void {
    this.board = boardNode;
    this.onStateCb = onState;
    this.build();
  }

  /* ---------------- UI 构建 ---------------- */

  private build(): void {
    const panel = new Node('NetPanel');
    panel.parent = this.node;
    panel.layer = 33554432;

    const totalH = SIZE.rowHeight * 2 + SIZE.gap * 3 + 40;

    // 背景
    const bg = panel.addComponent(Graphics);
    bg.fillColor = COL.panelBg;
    bg.roundRect(
      -SIZE.panelWidth / 2,
      -totalH / 2,
      SIZE.panelWidth,
      totalH,
      10,
    );
    bg.fill();
    bg.lineWidth = 1;
    bg.strokeColor = COL.border;
    bg.roundRect(-SIZE.panelWidth / 2, -totalH / 2, SIZE.panelWidth, totalH, 10);
    bg.stroke();

    const ui = panel.addComponent(UITransform);
    ui.setContentSize(SIZE.panelWidth, totalH);

    /* 第一行：服务器 / 房间 / 昵称 */
    const row1Y = totalH / 2 - SIZE.rowHeight / 2 - 10;
    this.serverBox = this.makeEditBox(
      panel,
      -SIZE.panelWidth / 2 + 20,
      row1Y,
      SIZE.inputWidth * 0.5,
      '服务器',
      DEFAULTS.server,
    );
    this.roomBox = this.makeEditBox(
      panel,
      -SIZE.panelWidth / 2 + 20 + SIZE.inputWidth * 0.5 + SIZE.gap,
      row1Y,
      SIZE.inputWidth * 0.28,
      '房间号',
      DEFAULTS.room,
    );
    this.nameBox = this.makeEditBox(
      panel,
      -SIZE.panelWidth / 2 + 20 + SIZE.inputWidth * 0.78 + SIZE.gap * 2,
      row1Y,
      SIZE.inputWidth * 0.22,
      '昵称',
      this.randomName(),
    );

    /* 第二行：连接按钮 + 状态 + 角色 + 上桌/离桌 */
    const row2Y = row1Y - SIZE.rowHeight - SIZE.gap;

    const connectBtn = this.makeButton(panel, '连接', COL.btnPrimary, () => this.toggleConnect());
    connectBtn.node.setPosition(-SIZE.panelWidth / 2 + 20 + SIZE.btnWidth / 2, row2Y, 0);

    this.statusLabel = this.makeLabel(
      panel,
      -SIZE.panelWidth / 2 + 20 + SIZE.btnWidth + SIZE.gap + 120,
      row2Y,
      '未连接',
      COL.muted,
      18,
    );

    this.roleLabel = this.makeLabel(
      panel,
      SIZE.panelWidth / 2 - 20 - SIZE.btnWidth - 130,
      row2Y,
      '',
      COL.muted,
      18,
    );

    const seatBtnNode = this.makeButton(
      panel,
      '上桌',
      COL.btnBg,
      () => this.toggleSeat(),
    );
    seatBtnNode.node.setPosition(SIZE.panelWidth / 2 - 20 - SIZE.btnWidth / 2, row2Y, 0);
    this.seatBtn = seatBtnNode;
    this.seatBtnLabel = seatBtnNode.node.getComponentInChildren(Label);
    seatBtnNode.node.active = false;

    this.node.setPosition(0, 0, 0);
  }

  /** 造一个 EditBox */
  private makeEditBox(
    parent: Node,
    x: number,
    y: number,
    width: number,
    placeholder: string,
    value: string,
  ): EditBox {
    const n = new Node(`Input-${placeholder}`);
    n.parent = parent;
    n.layer = 33554432;
    n.setPosition(x + width / 2, y, 0);

    const ui = n.addComponent(UITransform);
    ui.setContentSize(width, SIZE.btnHeight);

    // 背景
    const bg = n.addComponent(Graphics);
    bg.fillColor = new Color(255, 255, 255, 255);
    bg.roundRect(-width / 2, -SIZE.btnHeight / 2, width, SIZE.btnHeight, 6);
    bg.fill();
    bg.lineWidth = 1;
    bg.strokeColor = COL.border;
    bg.roundRect(-width / 2, -SIZE.btnHeight / 2, width, SIZE.btnHeight, 6);
    bg.stroke();

    const eb = n.addComponent(EditBox);
    eb.string = value;
    eb.placeholder = placeholder;
    eb.fontSize = 18;
    eb.inputMode = EditBox.InputMode.SINGLE_LINE;

    return eb;
  }

  /** 造一个按钮 */
  private makeButton(
    parent: Node,
    text: string,
    bgColor: Color,
    onClick: () => void,
  ): Button {
    const n = new Node(`Btn-${text}`);
    n.parent = parent;
    n.layer = 33554432;

    const ui = n.addComponent(UITransform);
    ui.setContentSize(SIZE.btnWidth, SIZE.btnHeight);

    const g = n.addComponent(Graphics);
    g.fillColor = bgColor;
    g.roundRect(-SIZE.btnWidth / 2, -SIZE.btnHeight / 2, SIZE.btnWidth, SIZE.btnHeight, 6);
    g.fill();
    g.lineWidth = 1;
    g.strokeColor = COL.border;
    g.roundRect(-SIZE.btnWidth / 2, -SIZE.btnHeight / 2, SIZE.btnWidth, SIZE.btnHeight, 6);
    g.stroke();

    const lblNode = new Node('Label');
    lblNode.parent = n;
    lblNode.layer = 33554432;
    const lbl = lblNode.addComponent(Label);
    lbl.string = text;
    lbl.fontSize = 19;
    lbl.color = bgColor === COL.btnBg ? COL.ink : new Color(255, 255, 255, 255);
    lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
    lbl.verticalAlign = Label.VerticalAlign.CENTER;

    const btn = n.addComponent(Button);
    n.on(Node.EventType.TOUCH_END, onClick, this);

    return btn;
  }

  /** 造一个文本 */
  private makeLabel(
    parent: Node,
    x: number,
    y: number,
    text: string,
    color: Color,
    size: number,
  ): Label {
    const n = new Node('Label');
    n.parent = parent;
    n.layer = 33554432;
    n.setPosition(x, y, 0);

    const lbl = n.addComponent(Label);
    lbl.string = text;
    lbl.fontSize = size;
    lbl.color = color;
    lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
    lbl.verticalAlign = Label.VerticalAlign.CENTER;

    return lbl;
  }

  private randomName(): string {
    return '玩家' + Math.random().toString(36).slice(2, 6);
  }

  /* ---------------- 连接 ---------------- */

  private toggleConnect(): void {
    if (this.connected) {
      this.disconnect();
      return;
    }
    this.connect();
  }

  private connect(): void {
    const server = this.serverBox?.string?.trim() || DEFAULTS.server;
    const room = this.roomBox?.string?.trim() || DEFAULTS.room;
    const name = this.nameBox?.string?.trim() || this.randomName();

    if (!this.client) {
      this.client = new OnlineClient(
        server,
        room,
        name,
        {
          onState: (state) => {
            this.onStateCb?.(state);
          },
          onStatus: (status, detail) => {
            this.renderStatus(status, detail);
            this.connected = status === 'connected';
          },
          onRejected: (reason) => {
            if (this.statusLabel) {
              this.statusLabel.string = `动作被拒：${reason}`;
              this.statusLabel.color = COL.err;
            }
          },
          onRole: (role, downgraded) => {
            this.role = role;
            this.renderRole(downgraded);
          },
          onSpectators: (specs) => {
            this.renderSpectators(specs.length);
          },
          onSeats: () => {
            // 座位变化后刷新按钮可用性
            this.renderRole(false);
          },
          onDiverged: (detail) => {
            if (this.statusLabel) {
              this.statusLabel.string = `状态分歧：${detail}`;
              this.statusLabel.color = COL.err;
            }
          },
        },
        false,
      );
    }

    this.client.connect();
    if (this.statusLabel) {
      this.statusLabel.string = '连接中…';
      this.statusLabel.color = COL.warn;
    }
  }

  private disconnect(): void {
    this.client?.disconnect();
    this.connected = false;
    if (this.statusLabel) {
      this.statusLabel.string = '已断开';
      this.statusLabel.color = COL.muted;
    }
  }

  /** 上桌 / 离桌 */
  private toggleSeat(): void {
    if (!this.client) return;
    if (this.role === 'spectator') {
      this.client.sit();
    } else {
      this.client.stand();
    }
  }

  /* ---------------- 渲染 ---------------- */

  private renderStatus(status: OnlineStatus, detail?: string): void {
    if (!this.statusLabel) return;

    const text: Record<OnlineStatus, string> = {
      idle: '未连接',
      connecting: '连接中…',
      connected: '已连接',
      disconnected: '已断开',
      error: '连接出错',
      diverged: '状态分歧',
    };

    this.statusLabel.string = detail ? `${text[status]}（${detail}）` : text[status];
    this.statusLabel.color =
      status === 'connected'
        ? COL.ok
        : status === 'error' || status === 'diverged'
          ? COL.err
          : status === 'connecting' || status === 'disconnected'
            ? COL.warn
            : COL.muted;
  }

  private spectatorCount = 0;

  private renderSpectators(count: number): void {
    this.spectatorCount = count;
    this.renderRole(false);
  }

  private renderRole(downgraded: boolean): void {
    if (!this.roleLabel) return;

    const label: Record<RoomRole, string> = {
      seat1: '座位1（玩家A）',
      seat2: '座位2（玩家B）',
      spectator: '',
    };

    if (this.role === 'spectator') {
      this.roleLabel.string = `观战中 · ${this.spectatorCount} 人在看`;
      this.roleLabel.color = COL.warn;
    } else {
      this.roleLabel.string = label[this.role];
      this.roleLabel.color = COL.ok;
    }

    // 按钮文案与可用性
    if (this.seatBtn && this.seatBtnLabel) {
      this.seatBtn.node.active = this.connected;
      if (this.role === 'spectator') {
        this.seatBtnLabel.string = '上桌';
        const hasFree = this.client?.hasFreeSeat() ?? false;
        this.seatBtn.interactable = hasFree;
        this.seatBtnLabel.color = hasFree ? COL.ink : COL.muted;
      } else {
        this.seatBtnLabel.string = '离桌';
        this.seatBtn.interactable = true;
        this.seatBtnLabel.color = COL.ink;
      }
    }

    if (downgraded) {
      if (this.statusLabel) {
        this.statusLabel.string = '座位已满，已转为观战';
        this.statusLabel.color = COL.warn;
      }
    }
  }

  /* ---------------- 对外 ---------------- */

  /** 当前是否已连接 */
  isConnected(): boolean {
    return this.connected;
  }

  /** 当前角色 */
  getRole(): RoomRole {
    return this.role;
  }

  /** 通过联机提交动作（棋盘点击时调用） */
  submit(action: unknown): boolean {
    if (!this.client || !this.connected) return false;
    this.client.submit(action as never);
    return true;
  }

  /* ---------------- 供自动化测试 / 外部调用 ---------------- */

  /** 直接设置三个输入框（绕过 EditBox 的键盘输入） */
  setInputs(server: string, room: string, name: string): void {
    if (this.serverBox) this.serverBox.string = server;
    if (this.roomBox) this.roomBox.string = room;
    if (this.nameBox) this.nameBox.string = name;
  }

  /** 直接连接（用当前输入框的内容） */
  connectNow(): void {
    if (this.connected) return;
    this.connect();
  }

  /** 直接断开（供外部切换模式时调用） */
  disconnectNow(): void {
    if (!this.connected) return;
    this.disconnect();
  }

  /** 直接上桌 */
  sitNow(): void {
    this.client?.sit();
  }

  /** 直接离桌 */
  standNow(): void {
    this.client?.stand();
  }

  onDestroy(): void {
    this.client?.disconnect();
    this.client = null;
  }
}
