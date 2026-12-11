# JiuGong Plus

> A brand-new Jiugong game with local rules.

[![Rules](https://img.shields.io/badge/rules-v1.0-blue)](docs/RULES.md)
[![Engine test](https://img.shields.io/badge/engine%20test-7%2F7%20passed-brightgreen)](docs/tests/)

---

## What is this

**JiuGong Plus** is a two-player abstract strategy game. Nine tic-tac-toe boards are arranged in a 3×3 grid. When you play in cell *N* of a sub-board, your opponent's next move **must** be in sub-board *N*. Win three sub-boards in a line to win the game.

It is a variant of **Ultimate Tic-Tac-Toe**, with three rule changes — the first of which is the actual original idea.

## Differences from standard UTT

| Rule | Standard UTT | JiuGong Plus |
|---|---|---|
| **Target board already captured** | The *player to move* picks any board | **The capturer of that board** designates |
| **Endgame with no 3-in-a-row** | Draw | **Compare capture count**, most wins |
| **Opening move** | Any of 81 cells | **Cannot be the center of board 5** |

**Why the first one matters**: capturing a sub-board no longer just scores a cell on the big board — it **permanently grants you routing authority** whenever someone is sent into it. Sending your opponent into a board you own becomes a real attacking tactic, which does not exist in standard UTT.

Full rules (Chinese, authoritative): [docs/RULES.md](docs/RULES.md).

## Key rules at a glance

```
Board numbering (sub-boards and cells use the SAME layout)
  ┌───┬───┬───┐
  │ 7 │ 8 │ 9 │
  ├───┼───┼───┤
  │ 4 │ 5 │ 6 │
  ├───┼───┼───┤
  │ 1 │ 2 │ 3 │
  └───┴───┴───┘
       bottom-left start → right → up
```

| | Rule |
|---|---|
| **Routing** | Play cell *N* → opponent must enter board *N* |
| **Opening** | Free choice, except board 5 / cell 5 |
| **Capture** | 3-in-a-row inside a board captures it; board is then sealed |
| **Drawn board** | Filled with no line → unowned, not scored, breaks any line |
| **Dead-board routing** | Target board owned by X → **X designates** the next board |
| **Victory** | Board-level 3-in-a-row wins immediately; otherwise most captures; tie = draw |

## Rule verifiability

The rules are not just prose — `docs/tests/` contains a reference implementation proving every rule translates into executable code without ambiguity:

```bash
python docs/tests/test_rules_engine.py
```

Seven scenarios: opening ban, forced play, dead-board redirection (3 branches), capture & seal, capture-count endgame, board-level line win, and a routing chain.

**Test effectiveness is guaranteed by mutation testing:**

```bash
python docs/tests/test_rules_mutation.py
```

It injects seven defects one at a time (e.g. "attribute dead-board routing to the player to move" = degrade to standard UTT) and confirms each one makes the corresponding scenario fail. All-green does not mean the tests work — only tests that can catch defects are real tests.

## Project layout

```
JiuGong_Plus/
├── README.md                  ← Chinese version
├── README.en.md               ← this file
├── LICENSE                    ← GPL-2.0
├── docs/
│   ├── RULES.md               ← rule book v1.0 (authoritative)
│   └── tests/
│       ├── test_rules_engine.py       ← reference implementation + scenarios
│       └── test_rules_mutation.py     ← mutation tests
└── Jiugong_play/              ← Unity project (currently an empty template)
```

## Status

| Module | Status |
|---|---|
| Rule design | ✅ v1.0 frozen |
| Rule verifiability | ✅ 7 scenarios + 7 mutations passing |
| Unity project | ⬜ Empty template (default SampleScene only) |
| Board rendering | ⬜ To do |
| Game logic | ⬜ To do |
| AI | ⬜ To do |

## Environment

- Unity **2022.1.23f1c1** (China edition), 2D template
- Dependencies: TextMeshPro 3.0.6, Timeline 1.7.2, Visual Scripting 1.7.8, uGUI
- Project root: `Jiugong_play/`
- Open: Unity Hub → Add project from disk → select `Jiugong_play/`

## Credits

Rule skeleton derived from [Ultimate Tic-Tac-Toe](https://en.wikipedia.org/wiki/Ultimate_tic-tac-toe), popularized by Ben Orlin in 2013 on [Math with Bad Drawings](https://web.archive.org/web/20210830092027/https://mathwithbaddrawings.com/2013/06/16/ultimate-tic-tac-toe/).

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
