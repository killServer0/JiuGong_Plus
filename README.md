# 九宫 Plus · JiuGong Plus

> A brand-new Jiugong game with local rules.

[![Rules](https://img.shields.io/badge/rules-v1.0-blue)](docs/RULES.md)
[![Engine test](https://img.shields.io/badge/engine%20test-7%2F7%20passed-brightgreen)](docs/tests/)
[![Cocos](https://img.shields.io/badge/Cocos%20Creator-4.x-black)](https://www.cocos.com/creator)

---

## 这是什么

**九宫 Plus** 是一款双人棋类游戏：9 个井字棋盘排成 3×3，你在某个子盘的第 N 格落子，对手下一步就必须去第 N 个子盘。先在子盘层面连成三点的玩家获胜。

它是 **Ultimate Tic-Tac-Toe（九井棋）** 的变体，在标准规则上做了三处改动，其中第一处是这个游戏真正的原创点。

## 与标准九井棋的差异

| 规则点 | 标准九井棋（UTT） | 九宫 Plus |
|---|---|---|
| **目标宫已被占领** | 行棋方自己任选 | **该宫的占领者**指定 |
| **终局无 3 连** | 和棋 | **比占领数**，多者胜 |
| **首手** | 81 格任选 | **禁中心宫的中心格** |

**核心差异解读**：占领一个子棋盘，除了在大棋盘上得一格，还**永久获得"被指向时我发号施令"的路由权**。因此"把对手赶进自己已占领的宫"成为主动战术 —— 这在标准九井棋里不存在。

详见 [docs/RULES.md](docs/RULES.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/RULES.md](docs/RULES.md) | **规则书 v1.0**（已冻结，含判定伪代码与示例） |
| [docs/DEPLOY.md](docs/DEPLOY.md) | **部署指南**（本地/局域网/生产、配置项、systemd、归档接口） |
| [CHANGELOG.md](CHANGELOG.md) | **变更日志**（1.0.0 → 当前，含每个版本的修复与设计说明） |
| [docs/decisions-tech-stack.md](docs/decisions-tech-stack.md) | 技术栈选型决策 |

规则以条目编号（`R1.1`、`R5.3`……）为准，代码与测试直接引用编号。

## 关键规则速览

```
棋盘编号（子棋盘 & 格位，两套完全同构）
  ┌───┬───┬───┐
  │ 7 │ 8 │ 9 │
  ├───┼───┼───┤
  │ 4 │ 5 │ 6 │
  ├───┼───┼───┤
  │ 1 │ 2 │ 3 │
  └───┴───┴───┘
       左下起 → 右 → 上
```

| | 规则 |
|---|---|
| **路由** | 落格位 N → 对手必须进宫 N |
| **首手** | 自选，但禁 5 号宫的 5 号格位 |
| **占领** | 宫内连 3 子即占；占领后该宫封死 |
| **平局宫** | 下满未连成 → 无归属，不计分，不参与连线 |
| **死宫重定向** | 目标宫被 X 占领 → **X 指定**下一手去哪 |
| **胜利** | 宫级 3 连立即胜；否则比占领数；相同则平局 |

## 规则可执行性验证

规则不是纸面描述 —— `packages/rules-core/` 是一份**零依赖的纯 TypeScript 规则内核**，
`docs/tests/` 里另有早期 Python 参考实现。

```bash
pnpm test:rules      # 33 例场景测试，逐条对齐 R1–R7
pnpm test:mutation   # 8 个变异，验证场景测试真的能捕获缺陷
pnpm test:diff       # 跨语言差分：TS 内核 vs Python 独立实现，逐手比对
```

**测试有效性用变异测试保证**：

该脚本逐个注入 8 个缺陷（如"把死宫路由权错归行棋方"＝退化成标准九井棋），
确认每个缺陷都能让对应场景变 FAIL。**全绿不等于测试有效** —— 只有能捕获缺陷的测试才是真测试。

这个方法在本项目**两次抓到真实缺陷**：Python 版首版场景测试自测自答（改实现照样全绿），
TS 移植时丢失的权限校验（`state.chooser !== player` 成了死代码）。

## 项目结构

```
JiuGong_Plus/
├── README.md                  ← 本文件
├── README.en.md               ← 英文版
├── AGENTS.md                  ← 开发约定（架构 / 测试分层 / 提交规范）
├── LICENSE                    ← GPL-2.0
├── docs/
│   ├── RULES.md               ← 规则书 v1.0（权威）
│   ├── decisions-tech-stack.md← 技术栈选型决策
│   └── tests/                 ← Python 参考实现（历史版本）
├── packages/
│   ├── rules-core/            ← 规则内核（纯 TS，零运行时依赖）
│   │   ├── src/               ← types / engine / replay / rng
│   │   └── tests/             ← 场景 + 变异 + 跨语言差分
│   ├── ai/                   ← AI 对手（评估 + 搜索，只依赖 rules-core）
│   │   ├── src/               ← moves / evaluate / search / player
│   │   └── tests/             ← 场景 + 变异
│   ├── protocol/              ← 联机消息协议 + 复算校验
│   └── server/                ← 权威对局服务器（事件溯源，ws）
├── apps/
│   └── web/                   ← Web 宿主（Vite + 原生 DOM）★ 可玩
│       ├── src/               ← view / style / main
│       ├── tests/e2e/         ← 浏览器验收（行为 + 几何 + 排版 + 有效性）
│       └── screenshots/       ← 验收截图
└── apps/cocos/                ← Cocos Creator 宿主（待建）
```

## 开发状态

| 模块 | 状态 |
|---|---|
| 规则设计 | ✅ v1.0 冻结 |
| 技术栈选型 | ✅ Cocos Creator + TypeScript（见 `docs/decisions-tech-stack.md`） |
| 规则内核（TS） | ✅ 89 场景（含存档/悔棋/回放）+ 27 变异 + 13 跨语言差分 |
| Web 宿主 | ✅ 可玩，178 例浏览器验收（含移动端）+ 10 例单元测试 |
| Cocos 宿主 | ✅ 可构建可运行且**支持联机**（Cocos Creator 3.8.8），10 项验收 |
| AI 对手 | ✅ negamax 式搜索，4 档难度，34 例场景 + 8 变异 |
| 联机对战 | ✅ 权威服务器 + 事件溯源 + 客户端复算校验 |
| 观战模式 | ✅ 不占座位、不能落子；多人同时观战（上限可配） |
| 房间机制 | ✅ YGOMobile 式：房号进入、上桌/观战可选、满员自动转观战、观战可上桌 |
| 观战者视角 | ✅ 身份徽章 + 名单 + 只读棋盘标记，与玩家界面可区分 |
| 自动重连 | ✅ 指数退避（600ms→15s 封顶），主动断开不重连 |
| 服务端持久化 | ✅ 原子写盘，重启后用动作流重算恢复 |
| 归档清理 | ✅ 已结束对局移入 archive/，默认保留最近 50 场 |
| 归档浏览 | ✅ 列表 + 筛选 + 分页 + 删除 + 点击回放，服务端存档经内核校验 |
| 移动端适配 | ✅ 手机/平板/横屏断点，触控目标 ≥40px |
| PWA | ✅ 可安装到桌面、离线可打开（Service Worker） |
| 配置化 | ✅ 命令行 / 环境变量 / 配置文件三级覆盖 |
| 端到端冒烟 | ✅ `pnpm smoke` 走完真实对战全流程（22 项检查） |
| 稳定性加固 | ✅ 心跳、房间回收、消息限额、单 IP 连接上限 |
| 对局存档 | ✅ 导出/导入 JSON，内核复算校验坏存档 |
| 悔棋 | ✅ 内核重放实现，联机模式禁用 |
| 对局回放 | ✅ 逐步/拖动/变速播放，只读棋盘；可直接打开存档回放 |
| 联机局导出/回放 | ✅ 历史取自服务器动作流 |

## 本地运行

```bash
pnpm install
pnpm --filter @jiugong/web dev     # 打开 http://127.0.0.1:5180
pnpm --filter @jiugong/server start  # 联机服务器（:5181）
```

### 跑测试

```bash
pnpm test:rules                    # 内核场景测试
pnpm test:mutation                 # 内核变异测试（验证测试有效性）
pnpm test:diff                     # 跨语言差分（需 Python）
pnpm --filter @jiugong/protocol test  # 协议与复算校验
pnpm --filter @jiugong/server test    # 房间逻辑 + 端到端
pnpm --filter @jiugong/web test:e2e  # 浏览器验收（含联机，需 chromium）
```

## 环境

- Node ≥ 20、pnpm 11（开发内核与 Web 宿主）
- Cocos Creator 4.x —— 待安装（见 docs/decisions-tech-stack.md）
- ~~Unity~~ —— 已被技术栈决策取代，空模板已清理

## 致谢

规则骨架源自 [Ultimate Tic-Tac-Toe](https://en.wikipedia.org/wiki/Ultimate_tic-tac-toe)（中文标准译名"九井棋"），由 Ben Orlin 于 2013 年在 [Math with Bad Drawings](https://web.archive.org/web/20210830092027/https://mathwithbaddrawings.com/2013/06/16/ultimate-tic-tac-toe/) 上推广。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
