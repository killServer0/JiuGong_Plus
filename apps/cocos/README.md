# 九宫 Plus · Cocos Creator 宿主

用 Cocos Creator 3.8.8 实现的第二宿主（第一宿主是 `apps/web`）。

## 为什么有这一端

- 能产出**原生安装包**（Android / iOS / 微信小游戏），上商店不受 WebView 政策限制
- 一份代码可发布多端

Web 版是主力开发端（迭代快、测试全），Cocos 版面向移动端发布。

## 架构

```
apps/cocos/
├── assets/
│   ├── scenes/main.scene          场景（只放一个挂脚本的空节点）
│   └── scripts/
│       ├── core/                  规则内核副本（零依赖，从 packages/rules-core 复制）
│       └── JiugongBoard.ts        渲染层（Graphics + Label + 触摸）
├── tests/build.spec.ts            构建产物验收（Playwright）
└── playwright.config.ts
```

**关键设计**：UI 全部由代码动态创建，场景里只有一个空节点 + 组件。

原因：`.scene` 是编辑器序列化格式，`__id__` 引用和组件 ID 都要精确匹配，
手写极易出错（实测手写场景能编译但运行白屏 / 组件被标记 corrupted）。

## 内核如何复用

`packages/rules-core` 是**零运行时依赖**的纯 TypeScript（仅 29 KB）。
Cocos 的脚本编译器不识别 workspace 包名（`@jiugong/rules-core` not found），
所以这里把内核源码**复制**进 `assets/scripts/core/`。

⚠️ 修改内核后需要同步：

```bash
# 从仓库根目录执行
node scripts/sync-core.mjs   # 或手动复制 + 修正 .js 后缀
```

复制时要把 `from './xxx.js'` 改成 `from './xxx'`（Cocos 不要 .js 后缀）。

## 环境要求

| 项 | 版本 | 说明 |
|---|---|---|
| Cocos Creator | 3.8.8 | 本机安装在 `D:\CocosCreator-3.8.8` |
| Node.js | 20+ | 构建与测试需要 |

### ⚠️ 关键环境变量

**必须清除 `ELECTRON_RUN_AS_NODE`**：

```bash
# PowerShell
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

如果这个变量被设为 `1`，CocosCreator.exe 会退化成纯 Node 进程，
所有 Electron 参数（`--project` / `--build`）都会被拒绝：

```
CocosCreator.exe: bad option: --project
```

## 构建

```bash
# 清除会干扰的环境变量
$env:ELECTRON_RUN_AS_NODE = $null

& "D:\CocosCreator-3.8.8\CocosCreator.exe" --project . --build "platform=web-mobile;debug=true"
```

退出码：

- `36` 构建成功
- `32` 参数不合法
- `34` 构建过程出错

产物在 `build/web-mobile/`（约 6.5 MB）。

### 其他平台

```bash
# Android（需要 Android SDK + JDK）
--build "platform=android;debug=true"

# 微信小游戏
--build "platform=wechatgame;debug=true"
```

## 验收

```bash
pnpm --filter @jiugong/cocos test:build
```

会起 `http-server` 托管 `build/web-mobile`，然后用 Playwright 验证：

1. 页面加载无致命错误
2. 场景加载、组件挂载成功
3. 棋盘渲染出 9 个宫、开局 0 棋子
4. **点击能落子**（证明与内核联通）
5. 截图留档

## 踩过的坑（重要）

| 现象 | 根因 | 解法 |
|---|---|---|
| `V8 startup snapshot file` 错误 | `Expand-Archive` 没解压出 `snapshot_blob.bin` | 从 ZIP 单独提取该文件 |
| `bad option: --project` | `ELECTRON_RUN_AS_NODE=1` | 清除该环境变量 |
| `Module "@jiugong/rules-core" not found` | Cocos 不认 workspace 包名 | 复制内核源码进 assets |
| 卡在启动画面 | 场景没有 Camera | 代码里动态创建 Camera |
| `component ... is corrupted` | 组件 `__type__` 用了 UUID | 改用压缩类 ID |
| 点击无反应 | Cocos UI 事件收不到 / 坐标转换错 | 用原生 `pointerdown` + 纯数学映射 |

### 组件 ID 的正确写法

场景里引用自定义脚本时，`__type__` **不是 UUID**，而是压缩后的类 ID。

从构建产物的 `assets/main/index.js` 里找：

```js
cclegacy._RF.push({}, "3100flYEVlC0ZxLgaqiPjvU", "JiugongBoard", undefined);
```

这个 `3100flYEVlC0ZxLgaqiPjvU` 就是场景里要填的值（由 UUID
`3100f958-1159-42d1-9c4b-81aaa23e3bd4` 压缩而来）。

## 代码组织

`JiugongBoard.ts` 里没有任何规则逻辑 —— 它只做两件事：

```ts
// 1. 把 GameState 画出来
private render(): void { /* Graphics 画线、Label 画棋子 */ }

// 2. 把点击变成 Action
private submit(action: Action): void {
  const result = applyAction(this.state, action);  // 来自 core
  this.state = result.state;
  this.render();
}
```

坐标换算：

- 规则编号是**左下起、行优先**（`7 8 9 / 4 5 6 / 1 2 3`）
- Cocos 节点坐标原点在左下（y 向上），**与 Web 的 CSS Grid 相反**
- 所以这里**不需要**像 Web 那样翻转行号

## 未完成

- **联机层**：WebSocket + 房间机制（上桌/观战）尚未移植，当前是单机可玩
- **AI 对手**：`packages/ai` 未移植（同样零引擎依赖，可直接复制）
- **真机验证**：只在桌面浏览器验证过产物，未在 Android / iOS 实机跑
