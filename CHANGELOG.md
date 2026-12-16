# CHANGELOG

本文件的格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：
规则变更动次版本号，功能变更动次版本号，修复动修订号。

---

## [1.8.0] — 2026-12-16

### 新增

- **YGOMobile 式房间机制**
  - 输入相同房号进同一房间，房号不同互相隔离
  - 入房可选「上桌」或「只想观战」
  - **想上桌但满座 → 自动转观战**（不把人挡在门外），并有明确提示
  - **空位出现后，观战者可以随时上桌**
  - 座位上可以「离桌」转回观战（换人接手）
  - **对局已开始也能中途加入观战**，进入即看到当前进度
- **座位条**：显示「座位1 某某 · 座位2 空」，满座时用暖色提示
- **反向代理支持**：`--trustProxy` 读取 `X-Forwarded-For`
  - 不开的话，代理后面所有客户端会被当成同一 IP，按 IP 限流直接失效
  - 默认关闭（该头可被伪造，直连时不该信任）
- **稳定性加固**
  - 心跳 ping（30 秒）—— 及时发现幽灵连接
  - 房间空闲回收（30 分钟无在线成员）—— 防止内存只增不减
  - `maxPayload` 64KB —— 挡住「一条大包吃掉内存」
  - 单 IP 连接数上限（默认 30）—— 防止一个人开几千连接打垮服务

### 变更

- **断线不再立即移除成员**，只标记离线
  - 原因：手机切后台、WiFi 抖动都会触发 close，但玩家通常会重连回来
  - 立刻移除的话，座位和观战身份就没了
  - 长期不回来的靠房间空闲回收处理
- `isSpectating()` 改为读取**运行时角色**而非入房意图
  - 因为身份会变：满座降级、离桌、上桌

### 修复

- **`onRoleChange` 没被合并进构造器的 options**：回调永远是 undefined，
  降级提示不弹出，玩家不知道自己已经变成观战
- **离桌后观战徽章不出现**：`setSelfRole` 只改了内部标记，
  没有重绘观战条；且 `onSpectators` 用入房意图覆盖了正确身份
- **降级判定客户端自己推断不可靠**：改为**服务器在 welcome 里明确告知**
  （`room.downgraded`），客户端不再猜

### 设计说明

- 降级由服务器判定而非客户端推断 —— 服务器最清楚当时有没有空位
- 房间回收前先落盘（已结束的进归档），数据不丢
- 与旧客户端的兼容：`join` 的 `spectator` 字段保留，等价于 `role: 'spectate'`

---

## [1.9.0] — 2026-12-16

### 新增

- **PWA 支持**：可安装到手机桌面，离线可打开
  - `manifest.webmanifest`（名称、图标、standalone 显示、快捷方式）
  - `sw.js`（Service Worker：网络优先 + 断网回退缓存）
  - 应用图标（九宫格 + 中央 X，程序生成，无外部依赖）
  - iOS 专用 meta（`apple-touch-icon` / `apple-mobile-web-app-capable`）
  - 「安装到桌面」提示；iOS Safari 不支持该事件时改为文字说明
- **手机可玩性验收**：用真实局域网 IP 跑通「两个手机 + 一个观战者」

### 变更

- `index.html` 新增 `viewport-fit=cover`（刘海屏用满屏幕）与 `user-scalable=no`
  - 棋类游戏双击缩放没意义，反而容易误触

### 设计说明

- **SW 只在生产构建注册**：开发时注册会让热更新被旧缓存挡住，排查极其痛苦
- **网络优先而非缓存优先**：联机游戏前端一更新，用户跑旧缓存会出现
  「别人能玩我不能」的诡异问题
- **动态接口不缓存**：`/health`、`/archive`、`/rooms` 每次都取最新

### 关于远程联机（重要说明）

PWA 让手机能**像 App 一样用**，但「远程」仍取决于服务器可达性：

| 场景 | 可行性 |
|---|---|
| 同一 WiFi（手机连电脑） | ✅ 已验证（192.168.3.82） |
| 手机用流量 / 异地 | ⚠️ 需服务器公网可达 |
| 上应用商店 | ❌ PWA 不行，需原生工程（Cocos 路线） |

公网可达有三条路（详见 `docs/DEPLOY.md`）：

1. **部署到云服务器**（最稳，¥10-30/月）
2. **内网穿透**（cloudflared / frp —— 本机 cloudflared 被 Clash TUN 拦截，需先加
   `argotunnel.com` / `trycloudflare.com` 的 DIRECT 规则）
3. **有公网 IP 的路由器端口映射**

---

## [2.0.0] — 2026-12-16

### 新增

- **Cocos Creator 3.8.8 宿主**（`apps/cocos/`）
  - 用官方 CLI 构建 web-mobile（`scripts/build-cocos.mjs`）
  - 渲染层 `JiugongBoard.ts`：Graphics 画线 + Label 画棋子 + 原生 pointerdown
  - 规则内核零改动复用（复制进 `assets/scripts/core/`，29 KB）
  - 5 项构建产物验收（Playwright）
  - 可产出 Android / iOS / 微信小游戏（需相应 SDK）
- **内核 API 统一**：`decider()` 从 `ai/` 与 `server/` 的两份实现合并进 `rules-core`

### 变更

- `packages/rules-core/src/engine.ts` 新增 `decider(state)` —— 之前 AI 与服务器各抄了一份

### 说明：Cocos 移植踩过的四个运行期坑

| 现象 | 根因 | 解法 |
|---|---|---|
| `V8 startup snapshot file` 错误 | `Expand-Archive` 漏解 `snapshot_blob.bin` | 从 ZIP 单独提取 |
| `bad option: --project` | `ELECTRON_RUN_AS_NODE=1` 让它退化成纯 Node | 构建前清除该变量 |
| 卡在启动画面 | 场景无 Camera | 代码动态创建 |
| `component ... is corrupted` | `__type__` 用了 UUID | 改用压缩类 ID |
| 点击无反应 | Cocos UI 事件收不到、坐标换算错 | 原生 `pointerdown` + 纯数学映射 |

### Cocos 版当前能力

| 能力 | 状态 |
|---|---|
| 规则内核（落子/路由/胜负） | ✅ 已联通（`forced=8` 验证 R3.1 正确） |
| 棋盘渲染 | ✅ 9 宫 + 81 格 + 棋子 + 强制宫高亮 |
| 触屏操作 | ✅ 原生 pointerdown，命中精确 |
| 联机对战 | ⬜ 未移植 |
| AI 对手 | ⬜ 未移植 |

---

## [2.1.0] — 2026-12-16

### 新增

- **Cocos 版联机对战**（`apps/cocos/`）
  - 复用 Web 版的 `OnlineClient`，零改动
  - 联机 UI：服务器 / 房间号 / 昵称输入、连接、角色显示、上桌/离桌
  - 5 项联机验收（两客户端各坐一座、状态同步、自动观战、观战上桌）

### 修复（Cocos 侧）

- **单机模式点击完全失效**：`submit()` 里联机委托返回 false（未连接）时
  直接 return，导致本地 `applyAction` 永远走不到。改成「委托返回 true 才 return」
- **棋盘坐标硬编码偏移**：`handlePointer` 写死 `+30`，而 `GameRoot` 把棋盘
  下移到 `-120`，命中全错。改为读 `worldPosition`
- **`worldPosition` 与 `visibleSize` 单位不混**：前者是 Canvas 本地坐标，
  后者是设计分辨率，直接混算得出画布外的坐标（y=750 而画布只有 720）。
  改用 `Camera.worldToScreen()` 一步换算

### 设计说明：为什么联机代码能零改动复用

`OnlineClient` 只用了 `WebSocket` 与 `setTimeout` 两个浏览器 API，
Cocos 的 web 平台就是浏览器环境，天然支持。
复制过来改一下 import 路径即可，不需要重写。

这是「内核与宿主解耦」的直接回报 —— 换渲染宿主，联机逻辑不动。

### Cocos 版当前能力

| 能力 | 状态 |
|---|---|
| 规则内核 | ✅ 已联通 |
| 棋盘渲染 | ✅ 9 宫 + 81 格 + 棋子 + 强制宫高亮 |
| 触屏操作 | ✅ 原生 pointerdown，坐标经 Camera 换算 |
| 联机对战 | ✅ 房间机制 / 上桌 / 观战 / 座位切换 |
| AI 对手 | ⬜ 未移植（`packages/ai` 同样零依赖） |

---

## [2.2.0] — 2026-12-16

### 新增

- **Cocos 版 AI 对手**（`apps/cocos/`）
  - 复用 `packages/ai`，零改动
  - 四档难度，AI 落子有 420ms 延迟让玩家看清
  - 支持「自己指定 + 自己落子」连走两步的递归
  - 5 项 AI 验收
- **Android APK 打包**（`scripts/build-android.mjs`）
  - 一键：Cocos 生成 Gradle 工程 + Gradle 编译 APK
  - 产物 22.2 MB，arm64-v8a，minSdk 21
  - 应用名「九宫 Plus」，包名 `com.jiugong.plus`
  - 完整工具链安装指南见 `docs/ANDROID.md`

### 修复

- **`scripts/sync-core.mjs` 只替换本包名**：`ai` 包引用 `@jiugong/rules-core`
  （另一个包），旧逻辑不换，构建报 `Module "@jiugong/rules-core" not found`。
  改为全局包名映射 + 残留检查，现在同时同步 `core` 与 `ai`
- **`apps/cocos/package.json` 的 name 是 `@jiugong/cocos`**：Cocos 直接把它写进
  Gradle 的 `rootProject.name`，含 `/` 导致 `BUILD FAILED`。改为 `jiugong-cocos`

### Android 打包踩过的四个坑

| 现象 | 根因 | 解法 |
|---|---|---|
| `This option is required` | 没传 `packageName` | 构建参数里给 |
| `Can't find the Android NDK/SDK path` | Cocos **不读** `ANDROID_HOME` | 显式传 `sdkPath` / `ndkPath` / `javaHome` |
| `project name must not contain '/'` | `package.json` 的 name 带 `/` | 改为 `jiugong-cocos` |
| Gradle 返回 `status=null` | Node 用 `cmd /c gradlew.bat` | 直接 `spawnSync(gradlew, { shell: true })` |

### Cocos 版能力总览

| 能力 | 状态 |
|---|---|
| 规则内核 | ✅ 已联通 |
| 棋盘渲染 | ✅ 9 宫 + 81 格 + 棋子 + 强制宫高亮 |
| 触屏操作 | ✅ 原生 pointerdown + Camera.worldToScreen |
| 联机对战 | ✅ 房间 / 上桌 / 观战 / 座位切换 |
| AI 对手 | ✅ 四档难度 |
| Android APK | ✅ 可构建（22.2 MB） |
| iOS | ⬜ 未做（需 macOS + Xcode） |

---

## [Unreleased]

### 计划中

- Cocos Creator 宿主（`apps/cocos/`）
- 真机（iOS / Android）验证
- 归档接口鉴权

---

## [1.7.0] — 2026-12-15

### 新增

- **观战者视角**：观战者看到「观战中 · 只读」徽章、蓝色观战栏、
  状态条前置「观战」、棋盘只读标记
- **观战者名单**：协议新增 `spectatorNames`，观战者能看到具体是谁在看
  （玩家侧仍只显示人数）
- **端到端冒烟验证**：`pnpm smoke` 走完真实对战全流程（22 项检查）

### 变更

- 玩家侧的观战提示保持简洁（只显示「N 人观战」），不列具体名字

### 说明

- `spectatorNames` 是**新增字段**而非改造 `spectators`，保持向后兼容

---

## [1.6.0] — 2026-12-15

### 新增

- **移动端适配**：`≤640px` / `≤420px` / `≤360px` / `max-height: 560px` 四档断点
  - 控件区换行、按钮 ≥40px、输入框 ≥16px（避免 iOS 强制放大）
  - 触屏 `touch-action: manipulation` 消除 300ms 延迟
  - `@media (hover: none)` 去掉触屏上会「粘住」的 hover
- **服务器配置化**：命令行 > 环境变量 > 配置文件 > 默认值
  - `--port` / `--maxSpectators` / `--maxArchived` / `--dataDir` / `--config`
  - 非法值明确报错（不静默用默认值）

### 修复

- **横屏棋盘撑破视口**：667×375 下棋盘高 614px，超出 412px 上限。
  根因是只看宽度的断点覆盖不到横屏，补 `max-height` 断点
- **回放滑块横向溢出 2px**：`width: 100%` 对 range input 会溢出，
  加 `display: block` + `max-width: 100%`

---

## [1.5.0] — 2026-12-15

### 新增

- **归档分页**：`offset` + `limit`，`total` 是筛选后总数，`hasMore` 标识下一页
- **归档筛选**：玩家名（模糊）、结果类型、时间范围、步数范围
- **归档删除**：`DELETE /archive/:roomId`，二次确认，只允许删已结束的对局（否则 409）
- **查询层拆成纯函数**：`packages/server/src/query.ts`（41 例单测）

### 变更

- 排序稳定化：同时间/步数按 `roomId` 兜底，避免分页重复或漏项
- 删除当前页唯一一条时自动回退上一页

### 设计说明

- 删除进行中的对局返回 409 —— 删掉等于把玩家踢出局

---

## [1.4.0] — 2026-12-15

### 新增

- **归档浏览**：`GET /archive`（摘要列表）+ `GET /archive/:roomId`（完整存档）
- **Web 归档界面**：「历史对局」按钮，点击任意一场直接回放
- **Web 单元测试**：引入 vitest（只扫 `tests/unit/`，与 Playwright 分开）

### 修复

- **`MemoryRoomStore.loadAll()` 返回已结束的对局**：与 `FileRoomStore` 语义不一致，
  导致启动时把几百场历史读进内存、玩家连上来看到「已经结束的对局」。
  日志暴露：`[persist] 恢复 250 个房间`（其中 200 场是归档）

### 设计说明

- 服务端返回的存档也要过 `parseSave` —— 服务端同样不可盲信
- 列表只返回摘要：50 场对局全量返回会让响应膨胀到几百 KB

---

## [1.3.0] — 2026-12-15

### 新增

- **服务端持久化**：原子写（`.tmp` + `rename`）、同房间写入串行排队
  - 目录分离：`rooms/` 进行中、`archive/` 已结束
  - 恢复时**用动作流重算**，不信任磁盘上的 `state`
  - 跑不通的房间整体丢弃
- **归档清理**：默认保留最近 50 场，只动 `archive/`
- **多观战者**：`spectators` 消息广播名册变化
- **观战者上限**：默认 10 人，超限发 `error` 并断开

### 修复

- **观战者改身份时「两头空」**：名额检查放在让座之后，
  导致座位已让出却因名额满被拒，玩家既不是玩家也不是观战者

### 设计说明

- 快照只存对局，不存连接态（观战者与 `online` 标志不落盘）
- 房间 id 转文件名时清洗特殊字符，防路径穿越

---

## [1.2.0] — 2026-12-15

### 新增

- **观战模式**：不占座位、不能落子、能看到对局
- **联机自动重连**：指数退避 600ms → 15s 封顶，主动断开不重连

### 修复

- **`setOptions` 幂等判断漏了 `spectator`**：勾选观战被判定为「无变化」，
  `options.spectator` 从未更新，观战者被当成普通玩家占了座位
- **同端口重启服务前没等端口释放**：`EADDRINUSE` 影响后续测试文件

---

## [1.1.0] — 2026-12-15

### 新增

- **对局存档**：导出/导入 JSON，只存动作序列
- **悔棋**：内核重放实现，联机模式禁用
- **对局回放**：逐步/拖动/变速播放，只读棋盘
- **存档直接回放**：打开 `.json` 即播，不改动当前对局
- **联机局导出/回放**：历史取自服务器动作流

### 修复

- **`undoToDecisionBy` 会多撤一步**：从 `length - 1` 开始找，
  跳过了「当前状态已满足」那一格
- **悔棋后走子记录未清**：只重绘棋盘，记录还留着已撤销的棋子
- **回放棋盘摊满整屏**：宫容器误用主棋盘的 `.jg-board`（620px 固定宽度），
  改用 `.jg-sub` 结构

### 设计说明

- 存档只存动作不存状态：存全量状态会在规则实现变更后与代码漂移
- 悔棋用重放而非状态栈：只有一条代码路径，不会与规则实现漂移
- 「回放存档」与「导入对局」语义不同：前者只读，后者接管当前对局

---

## [1.0.0] — 2026-12-12

### 首次发布

- **规则书 v1.0 冻结**（`docs/RULES.md`，条目 R1.1–R7.5）
- **TypeScript 规则内核**（`packages/rules-core/`，零运行时依赖）
  - 纯函数 + 确定性重放 + 事件流
  - 三层测试：场景 33 例 + 变异 8 例 + 跨语言差分 13 例
- **Python 参考实现**（`docs/tests/`），与 TS 版独立互验
- **AI 对手**（`packages/ai/`）：固定根视角 max/min，4 档难度
- **Web 宿主**（`apps/web/`）：Vite + 原生 DOM，可玩

### 说明

- 与标准九井棋（Ultimate Tic-Tac-Toe）的核心差异：**R5.1 / R5.3**
  目标宫被占领时，由**该宫的占领者**指定下一手（而非对手）
- AI 搜索不用经典 negamax：本作**决策方不一定交替**，
  用固定根视角的 max/min，且「是否取 max」只有一处表达式

---

## 版本演进总览

| 版本 | 主题 | 测试数 |
|---|---|---|
| 1.0.0 | 规则内核 + AI + Web | 88 |
| 1.1.0 | 存档 / 悔棋 / 回放 | 225 |
| 1.2.0 | 观战 / 重连 | 302 |
| 1.3.0 | 持久化 / 归档清理 / 多人观战 | 347 |
| 1.4.0 | 归档浏览 | 385 |
| 1.5.0 | 归档分页筛选删除 | 453 |
| 1.6.0 | 移动端 / 配置化 | 525 |
| 1.7.0 | 观战视角 / 冒烟验证 | 535 |
| 1.8.0 | YGOMobile 式房间机制 / 稳定性加固 / 反代支持 | 580 |
| 1.9.0 | PWA（可安装 / 离线可用）/ 手机验收 | 587 |
| 2.0.0 | Cocos Creator 宿主（可构建可运行） | 598 |
| 2.1.0 | Cocos 版联机对战 | 603 |
| 2.2.0 | Cocos 版 AI + Android APK | 608 |

当前总计：**593 个自动测试 + 15 项 Cocos 验收 + 22 项冒烟检查**。
