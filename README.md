# 九宫 Plus · JiuGong Plus

> A brand-new Jiugong game with local rules.

[![Rules](https://img.shields.io/badge/rules-v1.0-blue)](docs/RULES.md)
[![Engine test](https://img.shields.io/badge/engine%20test-7%2F7%20passed-brightgreen)](docs/tests/)
[![Unity](https://img.shields.io/badge/Unity-2022.1.23f1c1-black)](https://unity.com/)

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

## 规则文档

- **中文完整规则书**：[docs/RULES.md](docs/RULES.md)（v1.0 已冻结，含判定伪代码与示例）
- 规则以条目编号（`R1.1`、`R5.3`……）为准，代码与测试直接引用编号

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

规则不是纸面描述 —— `docs/tests/` 里有一份参考实现，证明每条规则可以无歧义地翻译成代码：

```bash
python docs/tests/test_rules_engine.py
```

覆盖 7 组场景：首手禁中心格、强制落子、死宫重定向（3 种分支）、宫内占领封死、终局比占领数、宫级 3 连、连续路由链。

**测试有效性用变异测试保证**：

```bash
python docs/tests/test_rules_mutation.py
```

该脚本逐个注入 7 个缺陷（如"把死宫路由权错归行棋方"＝退化成标准九井棋），确认每个缺陷都能让对应场景变 FAIL。**全绿不等于测试有效** —— 只有能捕获缺陷的测试才是真测试。

## 项目结构

```
JiuGong_Plus/
├── README.md                  ← 本文件
├── README.en.md               ← 英文版
├── LICENSE                    ← GPL-2.0
├── docs/
│   ├── RULES.md               ← 规则书 v1.0（权威）
│   └── tests/
│       ├── test_rules_engine.py       ← 参考实现 + 场景测试
│       └── test_rules_mutation.py     ← 变异测试（验证测试有效性）
└── Jiugong_play/              ← Unity 工程（当前为空模板）
```

## 开发状态

| 模块 | 状态 |
|---|---|
| 规则设计 | ✅ v1.0 冻结 |
| 规则可执行性验证 | ✅ 7 场景 + 7 变异全部通过 |
| Unity 工程 | ⬜ 空模板（仅默认 SampleScene） |
| 棋盘渲染 | ⬜ 待开发 |
| 对局逻辑 | ⬜ 待开发 |
| AI | ⬜ 待开发 |

## 环境

- Unity **2022.1.23f1c1**（中国版），2D 模板
- 依赖：TextMeshPro 3.0.6、Timeline 1.7.2、Visual Scripting 1.7.8、uGUI
- 工程根目录：`Jiugong_play/`
- 打开方式：Unity Hub → Add project from disk → 选择 `Jiugong_play/`

## 致谢

规则骨架源自 [Ultimate Tic-Tac-Toe](https://en.wikipedia.org/wiki/Ultimate_tic-tac-toe)（中文标准译名"九井棋"），由 Ben Orlin 于 2013 年在 [Math with Bad Drawings](https://web.archive.org/web/20210830092027/https://mathwithbaddrawings.com/2013/06/16/ultimate-tic-tac-toe/) 上推广。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
