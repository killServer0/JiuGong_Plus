# 技术栈选型决策 · 九宫 Plus

- **状态**：✅ **已决定**（2026-12-12）
- **决策**：**方案 B —— Cocos Creator + TypeScript**，规则内核独立成纯 TS 包
- **决策人**：项目所有者
- **相关**：[`docs/RULES.md`](RULES.md)（规则书 v1.0，已冻结）

---

## 1. 需求约束（来自提问 Q1–Q4）

| # | 约束 | 内容 | 确认结果 |
|---|---|---|---|
| Q1 | **分发** | 发布到网上让陌生人玩；**理想是能上应用商店** | **iOS 不必须**；仍需网上可玩 |
| Q2 | **功能范围** | 要哪些能力 | **要联机对战** + **要 AI 对手** |
| Q3 | **协作方式** | 代码以何种方式产出 | **都可以**（纯 TS 与 Cocos 均可接受） |
| Q4 | **生命周期 / 目标** | 项目性质与额外目标 | **要长期维护**，且**要积累「开发和维护 AI 项目」的经验** |

> Q1–Q4 原文（用户 2026-12-11 答复）：
> Q1-不必须 ／ Q2-要 ／ Q3-都可以 ／ Q4-要
> 其中 Q2 对应「要联机对战」与「要 AI 对手」，Q4 对应「要长期维护」与「要练 AI 项目经验」。

### 由约束推出的硬性技术要求

| # | 要求 | 由来 | 落地方式 |
|---|---|---|---|
| R-1 | **必须能产出原生安装包**（.apk；iOS 不必须则可用 PWA 代替） | Q1 | Cocos 构建；Web 端可 PWA 化 |
| R-2 | **代码层必须对 AI 友好** | Q3/Q4 | 纯 TypeScript，无引擎特有 DSL |
| R-3 | **规则内核必须与引擎解耦** | Q4 | `packages/rules-core` 零引擎依赖 |
| R-4 | **内核必须可确定性重放** | Q2 联机 | 纯函数 + 事件流 + 种子随机数，客户端与服务器可独立复算 |
| R-5 | **内核必须可被 AI 独立验证** | Q4 | Vitest 单测 + 变异测试 + **跨语言差分测试**（TS ↔ Python） |
| R-6 | **AI 对手必须与渲染解耦** | Q2 | 搜索算法跑在纯 TS 内核上，不依赖引擎帧循环 |
| R-7 | **依赖越少越好** | Q4 | 内核零运行时依赖 |

---

## 2. 仓库现状（决策依据）

| 事实 | 数值 | 含义 |
|---|---|---|
| Unity 工程代码量 | **0 行** | `Assets/` 下只有默认 `SampleScene.unity`（仅一个 Main Camera） |
| 工程总大小 | 0.7 MB / 37 文件 | 换引擎的沉没成本≈0 |
| 本机 Unity | **未安装** | 继续 Unity 需先下 5–10 GB 编辑器 + 中国版实名 |
| 本机 Node | v24.19.0（已装） | Web/TS 路线零安装成本 |
| 本机 pnpm | 11.5.0（已装） | 同上 |
| 现有 Unity 版本 | `2022.1.23f1c1` | 2022 Tech Stream，已被 2022.3 LTS 取代多年 |
| 已有规则资产 | `docs/RULES.md` + Python 参考实现 + 7 场景 + 7 变异 | 判定内核逻辑已验证，可跨语言移植 |

> 结论：「已经在用 Unity」只沉没了一个**空模板**。**换技术栈的边际成本接近于零**，因此不存在「为了不浪费而必须继续用 Unity」的理由。

---

## 3. 政策事实（决定了哪些路走不通）

### 3.1 套壳上不了商店

- **Apple 审核指南 4.2 Minimum Functionality**（[原文](https://developer.apple.com/app-store/review/guidelines/)）：
  > "Your app should include features, content, and UI that elevate it beyond **a repackaged website**. If your app is not particularly useful, unique, or 'app-like,' it doesn't belong on the App Store."

- **Google Play 反垃圾 / WebView 政策**（[原文](https://support.google.com/googleplay/android-developer/answer/9899034)）：
  > "We don't allow apps whose primary purpose is to provide a webview of a website, regardless of ownership"

- **4.2.6** 另规定：由模板/生成服务批量产出的 app 会被拒（除非由内容提供方直接提交）。

**推论**：「先做纯网页，以后套个壳上商店」这条看似省事的路**走不通**。商店版必须是**引擎打包出的原生包**（或至少是有原生能力、离线可玩、有独特功能的混合应用，不能只是 WebView）。

### 3.2 上架成本

| 商店 | 费用 | 来源 |
|---|---|---|
| Apple App Store | **99 USD / 年**（个人或组织） | [Apple Developer Program](https://developer.apple.com/programs/whats-included/) |
| Google Play | **25 USD 一次性** | [Play Console](https://support.google.com/googleplay/android-developer/answer/6112435) |
| 微信小游戏 | 无上架费（需企业/个人主体资质） | 微信开放平台 |

### 3.3 iOS 构建的现实约束

- **Xcode 只在 macOS 上**：Capacitor 的 iOS 平台需要 Xcode 27.0+（[Capacitor iOS 文档](https://capacitorjs.com/docs/ios)），Windows 上无法本地构建 iOS 包。
- 可行的绕法：**EAS Build 免费额度**（免费档含每月 15 次 Android + 15 次 iOS 构建，[Expo pricing](https://expo.dev/pricing)），或 **GitHub Actions 的 macOS runner**（公开仓库免费且不限量，[Actions limits](https://docs.github.com/en/actions/reference/limits)）。
- 备选：**Cocos Creator 可直接构建 iOS 原生工程**，同样需要 macOS + Xcode，但**不需要额外的云构建服务**。

---

## 4. 候选方案

### 方案 A：纯网页 · TypeScript + Vite（DOM/CSS）

- **技术栈**：TypeScript + Vite，棋盘用 HTML `<div>` + CSS Grid，**不使用游戏引擎**
- **为什么适合**：九宫 Plus 本质是回合制棋类，81 个格子用 DOM 画毫无压力；已有 Python 判定内核可近乎 1:1 翻成 TypeScript
- **开发难度 / 维护成本**：最低。`index.html` + `main.ts` + `rules.ts` + `style.css`，运行时零依赖
- **目标地区能否顺利使用**：能。部署即上传静态文件
- **你得自己管的东西**：无密钥、无数据库、无服务器
- **主要风险**：**满足不了 Q1 的「上应用商店」**（§3.1）。另若将来要做重动画，DOM 方案吃力
- **定位**：**作为「引擎层之下的共享核心」的宿主**，而非最终形态

### 方案 B：Cocos Creator（TypeScript）⭐ 推荐

- **技术栈**：Cocos Creator 4.x + **TypeScript**，2D
- **为什么适合**：
  1. **原生包产出**：直接构建 Android / iOS / 微信小游戏 / Web 四端，**商店审核无 4.2 风险**
  2. **AI 友好度最高**：代码是**纯 TypeScript**（不是引擎特有 DSL），场景是 JSON-like 资源文件，规则内核是**零引擎依赖的纯函数**
  3. **微信小游戏一键发布**（[官方文档](https://docs.cocos.com/creator/4.0/manual/zh/editor/publish/publish-wechatgame.html)）——国内陌生人触达成本最低
  4. 开源（[cocos/cocos4](https://github.com/cocos/cocos4)），无授权费、无收入分成、无席位限制
- **开发难度 / 维护成本**：中等。要学节点树/场景/组件，但 2D 棋类是最简单的引擎项目类型
- **目标地区能否顺利使用**：能。官网与编辑器国内可直接使用，微信生态自带分发
- **你得自己管的东西**：iOS 最终构建需要一台 Mac（或 $99/年的云构建）；无密钥、无数据库
- **主要风险**：编辑器体积约 1 GB；Cocos Creator 各小版本间有迁移成本（锁版本即可）；iOS 构建的 Mac 是主要门槛

### 方案 C：Web + Capacitor（TypeScript → 原生壳）

- **技术栈**：TypeScript + Vite + Capacitor 9
- **为什么适合**：一套代码同时产出 Web 与原生壳，AI 友好度高
- **开发难度 / 维护成本**：中等偏高。需要同时维护 Web 层与原生壳，且 Cap 插件生态对 AI 而言是**黑盒**（AI 无法在不查文档的情况下正确使用插件 API）
- **目标地区能否顺利使用**：能，但 Web 端国内访问需自建 CDN 或用国内云
- **你得自己管的东西**：Capacitor 配置、签名证书、原生工程；**商店审核有 4.2 风险**
- **主要风险**：本质仍是 WebView 套壳，**4.2 风险高**；AI 在原生插件上的出错率明显高于纯 TS

### 方案 D：继续 Unity（C#）

- **技术栈**：Unity 6 LTS 或 2022.3 LTS + C#
- **为什么适合**：仅当 Q4 是「我想学 Unity」。教程/资源/招聘需求最多
- **开发难度 / 维护成本**：**当前最高**。本机未装 Unity（5–10 GB + 中国版实名）；现有工程版本已过时，升级或重配的成本**大于从零新建**
- **目标地区能否顺利使用**：能。Unity Personal 在年收入/融资 < 20 万美元时免费
- **你得自己管的东西**：26 个 `ProjectSettings/*.asset`、`*.meta` 文件的引用完整性
- **主要风险**：**与 Q4 直接冲突**。C# + 引擎生命周期 + `.meta` GUID 引用 + 场景序列化 = 四重负担叠加，AI 每次改动的失败面在四个方案中最大；且 Unity 是商业闭源、有定价历史，长期维护有外部风险

---

## 5. 终评对比

|  | **A · 纯 Web** | **B · Cocos Creator** ⭐ | **C · Web + Capacitor** | **D · 继续 Unity** |
|---|---|---|---|---|
| 语言 | TypeScript | TypeScript | TypeScript | C# |
| **AI 友好度** | 高 | **高** | 高 | **低** |
| **商店审核** | ✗ 套壳必拒 | **✓ 原生包，无风险** | ⚠ 4.2 风险高 | ✓ 但代价最大 |
| 微信小游戏 | ✗ | **✓ 一键发布** | ✗ 需重写 | ✗ |
| 安装体积 | 0 | ≈1 GB 免安装 | 0 | 5–10 GB |
| 国内访问 | ⚠ 需 CDN | **✓ 微信生态自带流量** | ⚠ 需 CDN | ✓ |
| 长期维护 | ✓ 开源 | **✓ 开源，社区大** | ✓ 开源 | ⚠ 商业闭源，有定价史 |
| 规则内核可移植性 | **✓ 纯 TS** | **✓ 纯 TS** | ✓ 纯 TS | 需重写为 C# |

---

## 6. 决策

### 推荐：**方案 B（Cocos Creator + TypeScript）**

**起决定作用的那条理由：Q4 把选型标准从「哪个引擎功能最强」换成了「AI 写代码在这个仓库里的成功率有多高」，而 Cocos Creator 恰好同时满足 Q1 和 Q4。**

具体拆开说：

1. **对 Q4（AI 项目经验）**：Cocos Creator 的三个特征叠加，让 AI 的成功率最高——
   - 代码是**纯 TypeScript**，不是引擎特有 DSL，训练语料充足、生成模式稳定
   - **场景只是 JSON-like 资源文件**，AI 可以直接读懂和生成，不需要启动编辑器
   - **规则内核做成零引擎依赖的纯函数模块**，AI 能在不打开 Cocos 的情况下跑测试验证改动

   对比 Unity：C# 语法糖多、引擎生命周期（`Start`/`Update`/协程）与业务逻辑耦合、`.meta` 的 GUID 引用一旦断链排查极难、场景序列化对 AI 近乎不可读。这四条叠加，AI 每次改动的失败面是四个方案里最大的。

2. **对 Q1（上商店）**：Cocos 直接产出原生包，**4.2 与 Play 反垃圾政策都不适用**；还能一键发微信小游戏，国内陌生人触达最省事。

3. **对 Q2（长期维护）**：开源、无席位费、无收入分成、无授权条款变更风险。

4. **对 Q3（AI 生成与维护）**：规则内核 + 测试可以用 Vitest 独立跑，AI 改完逻辑立刻能自证——这正是「用项目练 AI 工程」最需要的能力。

### 备选与触发条件

- **若 iOS 优先级降低、想最快看到能玩的东西**：先用方案 A（纯 Web + TS）把规则内核和 UI 做出来，把 Cocos 当成「同一套 TS 代码换一个宿主」的**第二端**。因为内核是纯 TS，换宿主不改逻辑。这也让方案 B 变成渐进迁移而非推倒重来。
- **若最终确认不碰 iOS、只做国内分发**：方案 B 的「微信小游戏」单端已完全够用，成本再降。
- **若坚持要原生手感（动画、音效、触感反馈）**：方案 B 本来就满足，不需要改选。

### 方案 A 与 B 的关系（重要）

两者**不冲突**。推荐的做法是：

```
packages/rules-core/     ← 纯 TypeScript 规则内核（零引擎依赖）
                            从 docs/tests/test_rules_engine.py 移植
                            用 Vitest 跑同一套场景 + 变异测试
                            ↕ 同一份代码
   ├── apps/web/          ← 方案 A：Vite + DOM（先跑起来）
   └── apps/cocos/        ← 方案 B：Cocos Creator 工程（后上架）
```

这样「规则内核只有一份」既是架构上的正确，也让 AI 的工作面永远集中在**纯 TS 目录**里。

---

## 7. 四个待定问题的最终答案

| 问题 | 答案 | 对方案的影响 |
|---|---|---|
| iOS 是否必须？ | **不必须** | ✅ 大幅降低门槛：**不再需要 Mac**（省掉 99 USD/年 + Mac）。原生包只需 Android/微信小游戏；Web 端做 PWA 即可覆盖 iOS 用户（iOS 16+ 支持 PWA 安装）。**方案 B 不变** |
| 是否要联机对战？ | **要** | → 新增硬要求 **R-4：内核可确定性重放**。落地方案见 §7.1。**方案 B 不变** |
| 是否接受「规则内核与 UI 分仓」？ | **都可以** | 采纳分仓（`packages/rules-core`）。**方案 B 不变** |
| 是否要做 AI 对手？ | **要** | → 新增硬要求 **R-6：AI 与渲染解耦**。落地方案见 §7.2。**方案 B 不变** |

> **四个答案全部指向方案 B，无一改变推荐。**

### 7.1 联机对战 → 内核可确定性重放

联机架构（由「内核纯函数」这一前提自然导出）：

```
客户端                          服务器
  │                              │
  ├─ 输入事件 ──────────────────►│
  │                              ├─ 用 rules-core 跑权威对局
  │                              ├─ 广播事件流 + 状态快照
  │◄─────────────────────────────┤
  ├─ 用 rules-core 复算验证 ◄────┤
```

必须保证的性质：

1. **内核是纯函数**：`applyMove(state, action) → { state, events }`，不读时钟、不读随机源、不碰 IO
2. **随机性外置**：所有随机（AI 探索、随机开局）走**显式种子**的 PRNG，种子与调用序列一起进状态
3. **状态可序列化**：整个状态是纯 JSON，可传输、可存档、可回放
4. **事件流可重放**：`{ seq, action }` 序列能完整重建同一局
5. **客户端可离线校验**：客户端拿事件流本地复算，若与服务器快照不一致则说明实现有 bug（这正是 R-5 差分测试要覆盖的场景）

> 这是「用项目练 AI 工程」的高价值部分：**确定性内核 + 事件溯源**是联机游戏防作弊与断线重连的标准做法，也是 AI 辅助开发最容易出错、最需要自动化验证的地方。

### 7.2 AI 对手 → 搜索与渲染解耦

- 搜索算法（negamax / MCTS）**跑在 `rules-core` 之上**，输入输出都是纯数据：
  - 输入：`state`
  - 输出：`action`
- **不依赖引擎帧循环**：AI 可在 Web Worker / Node / 服务器端运行，不占渲染线程
- **可被 AI 独立测试**：用**已知局面 → 期望最佳着法**的用例表验证，不需启动游戏
- **必须遵守本作特有的路由规则**：目标宫已被占领时由**占领者指定**（R5.1），AI 的搜索空间包含「谁指定」这一分支——这与标准 UTT 不同，**现成 UTT 引擎不可直接复用**（详见 `docs/RULES.md` §11）

### 7.3 门槛变化（因 Q1 答案「iOS 不必须」）

| 项 | 原估算 | 现状态 |
|---|---|---|
| Apple Developer Program | 99 USD/年 | **不需要**（不做 iOS） |
| 构建 iOS 所需的 Mac | 必须 | **不需要** |
| Android 构建环境 | Android SDK + JDK | 需要（可用 GitHub Actions 跑） |
| 微信小游戏 | 无上架费 | 仍可用，作为国内主要分发渠道 |

> 结果：**零前置费用即可完成从开发到上架**。这让方案 B 的落地门槛只剩「装 Cocos Creator + Android SDK/JDK」。

---

## 8. 落地计划（确认后执行）

### 第 1 步：`packages/rules-core`（立即开始）

1. 从 `docs/tests/test_rules_engine.py` 移植规则内核到 TypeScript，**逐条对齐** `docs/RULES.md` 的 R 编号
2. 把 7 个场景测试 + 7 个变异测试一并移植
   > ⚠️ **变异测试必须一起移植**。上一轮已实测：没有变异测试时，"全绿"可能只是测试复现了实现——注入 4 个缺陷后测试仍然全绿。移植时必须保留「测试只走真实代码路径」这条纪律。
3. 加**跨语言差分测试**：TS 生成对局轨迹 → Python 独立复算 → 逐手比对
   > 这是 R-5 的核心：两份**独立实现**互验，比单份测试更有说服力，且能防止移植过程中把 Python 版的 bug 一起搬过来

### 第 2 步：`apps/web`（Vite + DOM）

先在浏览器里能玩：棋盘渲染、落子、路由提示、胜负判定。PWA 化后可覆盖 iOS 用户。

### 第 3 步：`apps/cocos`（Cocos Creator 工程）

复用同一个 `rules-core`，产出 Android 原生包与微信小游戏。

### 第 4 步：联机与 AI

- 联机：事件流 + 权威服务器 + 客户端复算校验
- AI：在 `rules-core` 上实现 negamax / MCTS，**遵守本作特有的死宫指定规则**

### 第 5 步：清理与上架

- 清理仓库里已过时的 Unity 工程（单独 PR）
- 上架准备：商店文案、截图、隐私政策

---

## 9. 决策摘要（一句话）

> **用 Cocos Creator + TypeScript 做，规则内核抽成零引擎依赖的纯 TS 包。**
> 因为项目的目标是「长期维护 + 练 AI 工程」，而联机与 AI 对手这两项需求又进一步要求内核**可确定性重放**、**可被 AI 独立验证**——纯 TS 内核正好全部满足。
> iOS 不必须，所以**零费用、零 Mac**即可从开发走到上架。
> 关键约束：**不能直接套用现成 UTT 引擎**（死宫路由权与终局判定两处逻辑与本作不同）。

---

## 参考链接

- [Apple App Review Guidelines 4.2](https://developer.apple.com/app-store/review/guidelines/)
- [Apple Developer Program（99 USD/年）](https://developer.apple.com/programs/whats-included/)
- [Google Play WebView 反垃圾政策](https://support.google.com/googleplay/android-developer/answer/9899034)
- [Google Play 注册（25 USD 一次性）](https://support.google.com/googleplay/android-developer/answer/6112435)
- [Cocos Creator 微信小游戏发布](https://docs.cocos.com/creator/4.0/manual/zh/editor/publish/publish-wechatgame.html)
- [cocos/cocos4（开源仓库）](https://github.com/cocos/cocos4)
- [Expo / EAS Build 定价](https://expo.dev/pricing)
- [GitHub Actions 运行器限制](https://docs.github.com/en/actions/reference/limits)
- [Capacitor iOS 文档](https://capacitorjs.com/docs/ios)
- [Ultimate Tic-Tac-Toe（规则来源）](https://en.wikipedia.org/wiki/Ultimate_tic-tac-toe)
