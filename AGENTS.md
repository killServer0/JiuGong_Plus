# 九宫 Plus · 开发约定

本文件只写**需要判断**的规则。纯机械的检查交给类型、测试与脚本 —— agent 跳过这类规则，什么都不会报错。

---

## 规则表

| 规则 | 由什么拦住 |
|---|---|
| 交差前跑通全部测试并附截图 | `pnpm test` + `pnpm --filter @jiugong/web test:e2e`（截图落在 `apps/web/screenshots/`） |
| 规则判定只能写在 `packages/rules-core`，视图层不许有规则逻辑 | 架构约定 + `apps/web` 不 import 引擎、内核零依赖 |
| 改了内核必须同时更新场景测试 | `packages/rules-core/tests/scenarios.test.ts`（33 例逐条对齐 R 编号） |
| 存档格式改动必须提升 `RULES_VERSION` | `packages/rules-core/src/replay.ts` 顶部常量 |
| 存档测试必须覆盖「坏存档被拒」 | `packages/rules-core/tests/save.test.ts` + `mutation-save.test.ts` |
| 悔棋/撤销必须测「决策方≠行棋方」 | `packages/rules-core/tests/undo.test.ts`（死宫重定向分支） |
| 选项无变化时不得重建联机连接 | `apps/web/src/view.ts` 的 `setOptions` 幂等判断 |
| 回放棋盘必须复用 `.jg-sub` 结构 | `apps/web/src/replay.ts`（避免宫容器被主棋盘样式撑爆） |
| 回放帧必须与「走前 N 步」一致 | `packages/rules-core/tests/replay.test.ts` |
| 「回放存档」不得改动当前对局（与「导入」的区别） | `apps/web/tests/e2e/replay-file.spec.ts` |
| 动作历史必须走统一入口 `getActions()`（联机时数据源不同） | `apps/web/src/view.ts` + `online-history.spec.ts` |
| `setOptions` 幂等判断必须覆盖所有影响对局的字段 | 漏掉 `spectator` 会让勾选观战被「无变化」吞掉 |
| 观战者改身份时须让出已有座位 | `packages/server/tests/spectator.test.ts`（实测 bug 回归） |
| 同端口重启服务前必须等端口释放 | `apps/web/tests/e2e/reconnect.spec.ts` 的 `waitPortFree` |
| 持久化恢复必须用动作流重算，不信任磁盘 state | `packages/server/src/server.ts` 的 `restore()` |
| 落盘必须原子写（.tmp + rename） | `packages/server/src/store.ts` 的 `doWrite` |
| 观战者名册变化要广播给所有人（含本人） | `spectators` 消息 + `broadcastSpectators` |
| 归档目录结构：`rooms/` 进行中，`archive/` 已结束 | 启动只恢复 `rooms/`，归档不参与恢复 |
| 观战名额检查必须在让座**之前** | 顺序反了会「两头空」：座位没了、观战也没进去 |
| 归档清理只动 `archive/`，进行中的永不清 | `pruneArchived` + `archive-limit.test.ts` |
| `loadAll` 只返回进行中的，归档走 `loadArchived` | 两者语义必须一致，否则启动会误恢复历史对局 |
| 服务端返回的存档也要过 `parseSave` | `ArchiveBrowser.openReplay` —— 服务端同样不可盲信 |
| 展示类纯函数放 `tests/unit/`，不要为它硬造终局 | `apps/web/vitest.config.ts` 只扫 `tests/unit/` |
| 归档查询（筛选/排序/分页）必须是纯函数 | `packages/server/src/query.ts`，HTTP 层只做参数解析与序列化 |
| 删除归档只允许 `finished: true`（否则 409） | 删进行中的对局等于把玩家踢出局 |
| 分页条隐藏时不要断言页码文本 | 只有一页时分页条不可见，读不到 label |
| 配置非法值必须报错，不能静默用默认值 | `packages/server/src/config.ts` + `config.test.ts` |
| 只看宽度的断点覆盖不到横屏，必须补 `max-height` | 667×375 宽度不窄，棋盘会按宽度撑破视口 |
| 移动端输入框字号必须 ≥16px | 否则 iOS Safari 聚焦时强制放大整页 |
| 触控目标 ≥40px 高 | `mobile.spec.ts` 逐按钮量像素（隐藏按钮不参与） |
| 身份判定用运行时角色，不用入房意图 | `isSpectating()` 读 `online.getRole()`，否则离桌后徽章不出现 |
| 降级由服务器判定（`room.downgraded`），客户端不推断 | 重连/重复 join 时客户端推断会出错 |
| 断线只标记离线，不立即移除成员 | 手机切后台/网络抖动会断线，移除后重连丢座位 |
| 空闲房间靠 `sweepIdleRooms` 回收，回收前先落盘 | 防内存只增不减，且数据不丢 |
| `GameOptions` 新增字段必须同时加进构造器 | 漏了 `onRoleChange` 导致回调永不触发 |
| Service Worker 只在生产构建注册 | dev 注册会让热更新被旧缓存挡住 |
| SW 用网络优先而非缓存优先 | 联机游戏跑旧缓存会出现「别人能玩我不能」 |
| `/health` `/archive` `/rooms` 不进 SW 缓存 | 动态数据必须实时 |
| Cocos 构建前必须清除 `ELECTRON_RUN_AS_NODE` | 否则退化成纯 Node，`--project` 被拒 |
| Cocos 场景引用脚本用**压缩类 ID**，不是 UUID | 用 UUID 会 `component corrupted` |
| Cocos 安装包解压后要补 `snapshot_blob.bin` | `Expand-Archive` 会漏，导致 V8 启动失败 |
| Cocos 触摸用原生 `pointerdown`，不用 Cocos 事件 | Cocos UI 事件实测收不到 |
| 改了 rules-core 要跑 `scripts/sync-core.mjs` | Cocos 侧是源码副本 |
| Cocos 坐标换算必须用 `Camera.worldToScreen()` | `worldPosition` 与 `visibleSize` 单位不同，混算会得出画布外的点 |
| 联机委托返回 false 时必须回退本地执行 | 否则单机模式点击完全失效 |
| 联机逻辑与 Web 版共用同一份 `OnlineClient` | 换渲染宿主不改网络逻辑 |
| Cocos 打包 Android 必须显式传 sdkPath/ndkPath/javaHome | Cocos 不读 ANDROID_HOME 环境变量 |
| `apps/cocos/package.json` 的 name 不能含 `/` | Cocos 直接写进 Gradle 的 rootProject.name |
| Node 调 gradlew 要 `shell: true` 且不包 `cmd /c` | 否则拿不到退出码（status=null） |
| Android 应用名改源模板的 strings.xml | `build/` 里的是生成物，每次覆盖 |
| Cocos UI 节点必须挂在 **Canvas** 下，不能挂 Scene 根 | Canvas 是 Scene 的子节点，挂 Scene 的节点不在渲染树里（节点树一切正常但屏幕上什么都没有）。`apps/cocos/tests/ui.spec.ts` 量像素 |
| Cocos 子组件不得在 build 里 `setPosition` 覆盖父组件定的位置 | 面板/棋盘的位置归 `GameRoot` 管，组件只在自己坐标系画内容 |
| Cocos 布局用「缩放后尺寸」算绝对坐标，不要用固定比例 | 比例不随缩放变，实测导致 `Board` 底部越界 92px、`NetPanel` 顶部越界 15px |
| Cocos 棋盘尺寸只有一个来源（`boardSizePx` 字段） | `render` / `handlePointer` / `hitTest` 都读它，曾经多处读 `LAYOUT.boardSize` 常量导致格线错位 |
| Cocos UI 必须用像素验收，不能只查节点 | `apps/cocos/tests/ui.spec.ts`：数按钮蓝色像素、量包围盒、真实鼠标点击。节点存在 ≠ 渲染出来 |
| Cocos 纹理用 Canvas2D 生成，不要手工拼 `Uint8Array` | 手拼在 WebGL2 下抛 `texSubImage2D` 且整屏黑 |
| 测试全绿不等于测试有效 | `packages/rules-core/tests/mutation.test.ts`（8 变异）+ `apps/web/tests/e2e/effectiveness.spec.ts`（4 注入） |
| 两份实现必须独立 | `packages/rules-core/tests/python_oracle.py` 不 import 仓库里的 Python 版 |
| 改了内核必须同步跨语言差分 | `pnpm test:diff`（TS vs Python 逐手比对） |
| 界面画错但功能测试照样绿 | `apps/web/tests/e2e/geometry.spec.ts` + `typography.spec.ts`（量真实像素，不查变量名） |
| 不要 `git add -A` | 仓库根目录有 `稿盘.png` 等本地文件，会被误提交 |

---

## 架构约定

```
packages/rules-core/     纯 TypeScript 规则内核，零运行时依赖
                         —— 所有判定、路由、胜负都在这里
packages/ai/             AI 对手（评估 + 搜索），只依赖 rules-core
packages/protocol/      联机消息协议（纯类型 + 编解码 + 复算校验）
packages/server/        权威对局服务器（事件溯源，ws 传输）
apps/web/                Web 宿主（Vite + 原生 DOM）
apps/cocos/              Cocos Creator 宿主（可构建可运行，内核源码内联）
```

**内核与宿主解耦**是硬约定。理由：

- 联机对战要求内核**可确定性重放**（纯函数 + 种子 PRNG + 可序列化状态 + 事件流）
- AI 对手要求搜索算法与渲染解耦
- AI 辅助开发要求工作面集中在纯 TS 目录

因此：

- 内核**不得** import 任何引擎 API、DOM API、Node API
- 内核的 `GameState` 必须是**纯 JSON 可序列化**（无 Map / Set / 类实例）
- 视图层**不得**包含规则逻辑，只能"把状态画出来"和"把点击变成动作"
- AI 包**不得** import 引擎 API；它只依赖 rules-core，可跑在 Node / Worker / 服务端
- protocol / server 包**不得** import 引擎或 DOM API
- 联机：**服务器权威**。客户端本地**不预演**动作，等服务器广播再更新；
  客户端用同一份 rules-core 复算校验，服务器快照只用来「对答案」

### AI 搜索的特殊约定

本作的**决策方不一定交替**，与经典 negamax 的「每 ply 换边」假设不同：

- 有待指定（chooser ≠ 0）→ 决策方是**该宫的占领者**，可能是对手
- 自己指定 + 自己落子 → 连续两次同一决策方

因此搜索**不用经典 negamax**，而是**固定根视角的 max/min**：

- 视角始终是根玩家，返回值永远是根玩家视角的分值
- 「当前是否取 max」只有**一处**表达式（isMaximizing），根节点与递归层共用
- 递归里**不做任何符号翻转**

⚠️ 若根节点与递归层各写一份 max/min 判据，变异测试只能改到其中一处，
另一处的错误就藏住了（本轮踩过：M2 变异存活）。

---

## 坐标与编号约定

规则书的编号是**左下起、行优先**（`docs/RULES.md` R1.3 / R1.4）：

```
       7 8 9      ← 上
       4 5 6      ← 中
       1 2 3      ← 下
```

**CSS Grid 的行 1 在上**，与规则相反。渲染时必须翻转：

- 逻辑行 0（下）→ CSS 行 9（宫）/ CSS 行 3（宫内）
- 用 `apps/web/src/view.ts` 的 `cssRow(logicalRow, totalRows)` 统一处理，别自己写死

DOM 顺序决定宫在外层网格里的位置。正确顺序是 `[7, 8, 9, 4, 5, 6, 1, 2, 3]`；
**简单倒序 `[9..1]` 是错的** —— 会让宫 1 跑到右下角。

---

## 测试的三层结构

不要只写第一层。

| 层 | 文件 | 作用 |
|---|---|---|
| 场景 | `packages/rules-core/tests/scenarios.test.ts` | 守规则行为，逐条对应 R 编号 |
| 变异 | `packages/rules-core/tests/mutation.test.ts` | **证明场景测试能抓 bug** |
| 差分 | `packages/rules-core/tests/diff.test.ts` | 两份独立实现互验，防移植带 bug |
| 浏览器 | `apps/web/tests/e2e/*.spec.ts` | 真浏览器里的行为 + 几何 + 排版 + 有效性 |

### 为什么必须有变异测试

本项目实测踩过两次：

1. Python 版首版场景测试全绿，但注入 4 个缺陷后**仍然全绿** —— 因为测试自己重写了路由逻辑，
   等于「测试复现了实现」。改为全部场景走真实 API 后才抓住。
2. TS 移植时丢掉了「只有占领者能指定」的权限校验（`state.chooser !== player` 成了死代码），
   M8 变异存活暴露了这一点。

**判断标准**：把要守的那部分故意弄坏，这个测试应该失败；只给内部变量改个名，它应该照样通过。

---

## 提交与 PR

- 分支命名：`feat/xxx`、`fix/xxx`、`docs/xxx`
- PR 描述要写清：**做了什么、测试结果、截图、没验证到的**
- 本仓库有堆叠 PR 依赖（#2 基于 #1），改 base 前先看 PR 列表
- **不要** `git add -A`：根目录有本地文件（如 `稿盘.png`）会被误提交

---

## 跑测试

```bash
pnpm install

pnpm --filter @jiugong/rules-core typecheck   # 内核类型检查
pnpm test:rules                               # 33 例场景
pnpm test:mutation                            # 27 变异（内核 8 + 存档 7 + 悔棋 5 + 回放 5 + 基线 2）
pnpm test:diff                                # 跨语言差分（需 Python）

pnpm --filter @jiugong/ai typecheck            # AI 类型检查
pnpm --filter @jiugong/ai test                # 34 例 AI 场景
pnpm --filter @jiugong/ai test:mutation        # 8 变异（AI 测试有效性）

pnpm --filter @jiugong/protocol test          # 19 例协议/复算校验 + 观战消息
pnpm --filter @jiugong/server test            # 209 例房间/观战/持久化/归档/查询/配置/房间机制 + 端到端

pnpm --filter @jiugong/web typecheck          # Web 类型检查
pnpm --filter @jiugong/web test              # 10 例 Web 单元测试（纯函数）
pnpm --filter @jiugong/web test:e2e           # 178 例浏览器验收（含联机、房间机制、观战、PWA、手机、归档、移动端）
pnpm --filter @jiugong/web test:sw            # 4 例 Service Worker（生产构建 + 离线）
pnpm --filter @jiugong/web dev                # 本地起服务（:5180）
```

浏览器测试首次需要 `npx playwright install chromium`。

---

## 规则改动流程

1. 改 `docs/RULES.md`（条目编号是契约，不要随便重排）
2. 改 `packages/rules-core/src/`
3. 改 `packages/rules-core/tests/scenarios.test.ts`（新增对应 R 编号的用例）
4. 若涉及终局归一化之类的语义，改 `packages/rules-core/tests/python_oracle.py` 对齐
5. 跑三层测试全绿
6. 若影响界面，改 `apps/web/` 并补 e2e

**不要跳过第 3 步** —— 规则书与测试必须同步，否则下次有人改规则会以为测试已经覆盖了。
