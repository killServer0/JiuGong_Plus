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
  view,
} from 'cc';
import { OnlineClient } from './net/online';
import type { OnlineStatus } from './net/online';
import type { RoomRole } from './net/protocol';
import type { GameState } from './core/index';

const { ccclass } = _decorator;

/**
 * 九宫 Plus · Cocos 联机控制面板
 *
 * 只负责「联机的壳」：连接 / 房间 / 昵称、连接状态、角色、上桌离桌。
 * 不做任何规则判定（那是棋盘与内核的事）。
 *
 * ## 渲染方式：全部 Graphics，与棋盘保持一致
 *
 * 这是踩了很多坑之后定的方案。项目里棋盘用 Graphics 是**已验证可用**的，
 * 面板照抄同一套做法就不会出意外：
 *
 *   - 背景用 Graphics.rect + fill
 *   - 按钮用 Graphics.rect + fill，文字用 Label 子节点
 *   - **不给背景节点加 UITransform** —— 棋盘 Bg 就没加，照样能画
 *
 * 试过但失败的方案（都留下了具体现象，避免以后重走）：
 *   - Sprite + 手工 Uint8Array 纹理 → WebGL2 `texSubImage2D` 报错、整屏黑
 *   - Sprite + Canvas2D 纹理 → 能画但 UITransform 尺寸被 Sprite 覆盖成 100×100
 *   - Graphics + 手动 setContentSize → 只画出中心 100×100 一小块
 */
const SIZE = {
  panelWidth: 700,
  panelHeight: 200,
  rowHeight: 56,
  gap: 10,
  btnWidth: 130,
  btnHeight: 48,
};

const COL = {
  panelBg: new Color(252, 250, 246, 255),
  border: new Color(196, 188, 176, 255),
  ink: new Color(35, 32, 28, 255),
  muted: new Color(122, 115, 106, 255),
  ok: new Color(31, 111, 74, 255),
  warn: new Color(196, 132, 30, 255),
  err: new Color(160, 60, 47, 255),
  btnBg: new Color(238, 233, 224, 255),
  btnPrimary: new Color(61, 126, 184, 255),
  white: new Color(255, 255, 255, 255),
};

const DEFAULTS = {
  server: 'ws://127.0.0.1:5181',
  room: 'room1',
};

@ccclass('NetPanel')
export class NetPanel extends Component {
  private client: OnlineClient | null = null;

  private serverBox: EditBox | null = null;
  private roomBox: EditBox | null = null;
  private nameBox: EditBox | null = null;

  private statusLabel: Label | null = null;
  private roleLabel: Label | null = null;
  private seatBtnNode: Node | null = null;
  private seatBtnLabel: Label | null = null;

  private role: RoomRole = 'spectator';
  private connected = false;
  private spectatorCount = 0;

  private onStateCb: ((state: GameState) => void) | null = null;

  init(_boardNode: Node, onState: (state: GameState) => void): void {
    this.onStateCb = onState;
    this.build();
  }

  /* ---------------- UI ---------------- */

  private build(): void {
    const totalH = SIZE.panelHeight;

    // 背景（与棋盘 Bg 同样做法：只加 Graphics，不加 UITransform）
    const bg = new Node('PanelBg');
    bg.parent = this.node;
    bg.layer = 33554432;
    /*
     * ⚠️ Graphics 会自动挂一个 UITransform，尺寸是 0×0，
     * 导致绘制内容被完全裁掉 —— 现象就是「节点树一切正常但屏幕上什么都没有」。
     *
     * 棋盘的 Bg 之所以能画，是因为它父节点 Board 的 UITransform 足够大，
     * 而 PanelBg 的父节点 NetPanel 尺寸虽然不小，但 Graphics 的裁剪
     * 用的是**自己**的 UITransform。必须显式设尺寸。
     */
    const bgUi = bg.getComponent(UITransform) ?? bg.addComponent(UITransform);
    bgUi.setContentSize(SIZE.panelWidth, totalH);

    const g = bg.addComponent(Graphics);
    g.fillColor = COL.panelBg;
    g.roundRect(-SIZE.panelWidth / 2, -totalH / 2, SIZE.panelWidth, totalH, 12);
    g.fill();
    g.lineWidth = 1.5;
    g.strokeColor = COL.border;
    g.roundRect(-SIZE.panelWidth / 2, -totalH / 2, SIZE.panelWidth, totalH, 12);
    g.stroke();

    /*
     * 布局一律用「面板左边界 L + 偏移」算，不要手写 -350+20 这类魔法数。
     *
     * 踩过的坑：原来手写了 -350+20+175+10 这种表达式，改一个宽度就要
     * 同步改后面所有项，漏改就溢出面板（实测输入框跑到屏幕外）。
     */
    const L = -SIZE.panelWidth / 2;
    const PAD = 20;
    const GAP = 10;

    const row1Y = totalH / 2 - 46;
    const row2Y = row1Y - 66;

    // 第一行：三个输入框按比例分配剩余宽度
    const innerW = SIZE.panelWidth - PAD * 2;
    const wServer = Math.floor(innerW * 0.46);
    const wRoom = Math.floor(innerW * 0.28);
    const wName = innerW - wServer - wRoom - GAP * 2;

    // cursor 是左边界，makeEditBox 收中心 x，所以各加半个宽度
    let cursor = L + PAD;
    this.serverBox = this.makeEditBox(cursor + wServer / 2, row1Y, wServer, '服务器', DEFAULTS.server);
    cursor += wServer + GAP;
    this.roomBox = this.makeEditBox(cursor + wRoom / 2, row1Y, wRoom, '房间号', DEFAULTS.room);
    cursor += wRoom + GAP;
    this.nameBox = this.makeEditBox(cursor + wName / 2, row1Y, wName, '昵称', randomName());

    // 第二行：连接按钮 + 状态 + 角色 + 上桌按钮
    const connectBtn = this.makeButton(L + PAD + SIZE.btnWidth / 2, row2Y, '连接', COL.btnPrimary, COL.white);
    connectBtn.on(Node.EventType.TOUCH_END, () => this.toggleConnect(), this);

    const statusX = L + PAD + SIZE.btnWidth + GAP + 120;
    this.statusLabel = this.makeLabel(statusX, row2Y, '未连接', COL.muted, 18);

    const seatX = SIZE.panelWidth / 2 - PAD - SIZE.btnWidth / 2;
    const roleX = seatX - SIZE.btnWidth / 2 - 90;
    this.roleLabel = this.makeLabel(roleX, row2Y, '', COL.muted, 18);

    const seatBtn = this.makeButton(seatX, row2Y, '上桌', COL.btnBg, COL.ink);
    seatBtn.on(Node.EventType.TOUCH_END, () => this.toggleSeat(), this);
    this.seatBtnNode = seatBtn;
    this.seatBtnLabel = seatBtn.getComponentInChildren(Label);
    seatBtn.active = false;
  }

  /** 输入框：Graphics 画框 + EditBox */
  private makeEditBox(
    x: number,
    y: number,
    width: number,
    placeholder: string,
    value: string,
  ): EditBox {
    /*
     * 输入框节点：锚点中心，位置直接用传进来的中心 x。
     *
     * ⚠️ 原来写 `setPosition(x + width / 2, ...)` 又把 x 当成左边界，
     * 与「锚点中心」的语义冲突，导致整块输入框往右偏了半个宽度 ——
     * 表现出来就是输入框盖住旁边的框、文字跑到面板外。
     */
    const n = new Node(`Input-${placeholder}`);
    n.parent = this.node;
    n.layer = 33554432;
    n.setPosition(x, y, 0);

    const boxUi = n.getComponent(UITransform) ?? n.addComponent(UITransform);
    boxUi.setAnchorPoint(0.5, 0.5);
    boxUi.setContentSize(width, SIZE.btnHeight);

    const g = n.addComponent(Graphics);
    g.fillColor = new Color(255, 255, 255, 255);
    g.roundRect(-width / 2, -SIZE.btnHeight / 2, width, SIZE.btnHeight, 6);
    g.fill();
    g.lineWidth = 1;
    g.strokeColor = COL.border;
    g.roundRect(-width / 2, -SIZE.btnHeight / 2, width, SIZE.btnHeight, 6);
    g.stroke();

    /*
     * 自己做 textLabel / placeholderLabel，不用 EditBox 的默认模板。
     *
     * 踩过的坑：EditBox 默认生成的两个 Label 尺寸是 0、位置也在原点，
     * 文字会跑到输入框外面（截图上看到服务器地址飘在面板左上角）。
     *
     * 显式建两个 Label 子节点，尺寸 = 输入框宽度减内边距，锚点居中，
     * overflow = CLAMP 保证不越界。
     */
    const labelW = width - 16;

    const textNode = new Node('TEXT_LABEL');
    textNode.parent = n;
    textNode.layer = 33554432;
    textNode.setPosition(0, 0, 0);
    const textUi = textNode.addComponent(UITransform);
    textUi.setAnchorPoint(0.5, 0.5);
    textUi.setContentSize(labelW, SIZE.btnHeight);
    const textLbl = textNode.addComponent(Label);
    textLbl.fontSize = 15;
    textLbl.color = COL.ink;
    textLbl.horizontalAlign = Label.HorizontalAlign.LEFT;
    textLbl.verticalAlign = Label.VerticalAlign.CENTER;
    textLbl.overflow = Label.Overflow.CLAMP;

    const placeNode = new Node('PLACEHOLDER_LABEL');
    placeNode.parent = n;
    placeNode.layer = 33554432;
    placeNode.setPosition(0, 0, 0);
    const placeUi = placeNode.addComponent(UITransform);
    placeUi.setAnchorPoint(0.5, 0.5);
    placeUi.setContentSize(labelW, SIZE.btnHeight);
    const placeLbl = placeNode.addComponent(Label);
    placeLbl.fontSize = 15;
    placeLbl.color = COL.muted;
    placeLbl.horizontalAlign = Label.HorizontalAlign.LEFT;
    placeLbl.verticalAlign = Label.VerticalAlign.CENTER;
    placeLbl.overflow = Label.Overflow.CLAMP;

    const eb = n.addComponent(EditBox);
    eb.textLabel = textLbl;
    eb.placeholderLabel = placeLbl;
    eb.string = value;
    eb.placeholder = placeholder;
    eb.fontSize = 15;
    eb.inputMode = EditBox.InputMode.SINGLE_LINE;

    return eb;
  }

  /** 按钮：Graphics 画底 + Label 写字 */
  private makeButton(
    x: number,
    y: number,
    text: string,
    bgColor: Color,
    textColor: Color,
  ): Node {
    const n = new Node(`Btn-${text}`);
    n.parent = this.node;
    n.layer = 33554432;
    n.setPosition(x, y, 0);

    const btnUi = n.getComponent(UITransform) ?? n.addComponent(UITransform);
    btnUi.setContentSize(SIZE.btnWidth, SIZE.btnHeight);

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
    lbl.color = textColor;
    lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
    lbl.verticalAlign = Label.VerticalAlign.CENTER;

    // Button 组件：没有 Sprite target 也能响应点击（用它自己的交互逻辑）
    n.addComponent(Button);

    return n;
  }

  private makeLabel(x: number, y: number, text: string, color: Color, size: number): Label {
    const n = new Node('Label');
    n.parent = this.node;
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

  /* ---------------- 连接 ---------------- */

  private toggleConnect(): void {
    if (this.connected) {
      this.disconnect();
    } else {
      this.connect();
    }
  }

  private connect(): void {
    const server = this.serverBox?.string?.trim() || DEFAULTS.server;
    const room = this.roomBox?.string?.trim() || DEFAULTS.room;
    const name = this.nameBox?.string?.trim() || randomName();

    if (!this.client) {
      this.client = new OnlineClient(
        server,
        room,
        name,
        {
          onState: (state) => this.onStateCb?.(state),
          onStatus: (status, detail) => {
            this.renderStatus(status, detail);
            this.connected = status === 'connected';
          },
          onRejected: (reason) => {
            if (this.statusLabel) {
              this.statusLabel.string = `被拒：${reason}`;
              this.statusLabel.color = COL.err;
            }
          },
          onRole: (role, downgraded) => {
            this.role = role;
            this.renderRole(downgraded);
          },
          onSpectators: (specs) => {
            this.spectatorCount = specs.length;
            this.renderRole(false);
          },
          onSeats: () => this.renderRole(false),
          onDiverged: (detail) => {
            if (this.statusLabel) {
              this.statusLabel.string = `分歧：${detail}`;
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

  private renderRole(downgraded: boolean): void {
    if (!this.roleLabel) return;

    if (this.role === 'spectator') {
      this.roleLabel.string = `观战中 · ${this.spectatorCount} 人`;
      this.roleLabel.color = COL.warn;
    } else {
      this.roleLabel.string = this.role === 'seat1' ? '座位1' : '座位2';
      this.roleLabel.color = COL.ok;
    }

    if (this.seatBtnNode && this.seatBtnLabel) {
      this.seatBtnNode.active = this.connected;
      if (this.role === 'spectator') {
        this.seatBtnLabel.string = '上桌';
        const free = this.client?.hasFreeSeat() ?? false;
        this.seatBtnLabel.color = free ? COL.ink : COL.muted;
      } else {
        this.seatBtnLabel.string = '离桌';
        this.seatBtnLabel.color = COL.ink;
      }
    }

    if (downgraded && this.statusLabel) {
      this.statusLabel.string = '座位已满，已转观战';
      this.statusLabel.color = COL.warn;
    }
  }

  /* ---------------- 对外 ---------------- */

  isConnected(): boolean {
    return this.connected;
  }

  getRole(): RoomRole {
    return this.role;
  }

  submit(action: unknown): boolean {
    if (!this.client || !this.connected) return false;
    this.client.submit(action as never);
    return true;
  }

  setInputs(server: string, room: string, name: string): void {
    if (this.serverBox) this.serverBox.string = server;
    if (this.roomBox) this.roomBox.string = room;
    if (this.nameBox) this.nameBox.string = name;
  }

  connectNow(): void {
    if (!this.connected) this.connect();
  }

  sitNow(): void {
    this.client?.sit();
  }

  standNow(): void {
    this.client?.stand();
  }

  disconnectNow(): void {
    if (this.connected) this.disconnect();
  }

  onDestroy(): void {
    this.client?.disconnect();
    this.client = null;
  }
}

function randomName(): string {
  return '玩家' + Math.random().toString(36).slice(2, 6);
}
