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
pnpm test:rules      # 33 scenarios, one per rule clause (R1–R7)
pnpm test:mutation   # 8 mutations, proving the scenarios can catch defects
pnpm test:diff       # cross-language diff: TS core vs independent Python impl
```

**Test effectiveness is guaranteed by mutation testing:**

It injects eight defects one at a time (e.g. "attribute dead-board routing to the player to move" = degrade to standard UTT) and confirms each one makes the corresponding scenario fail. All-green does not mean the tests work — only tests that can catch defects are real tests.

This method caught **two real defects** in this project: a self-fulfilling Python test suite (passing even after the implementation changed), and a lost permission check during the TypeScript port (`state.chooser !== player` had become dead code).

## Project layout

```
JiuGong_Plus/
├── README.md                  ← Chinese version
├── README.en.md               ← this file
├── AGENTS.md                  ← development conventions
├── LICENSE                    ← GPL-2.0
├── docs/
│   ├── RULES.md               ← rule book v1.0 (authoritative)
│   ├── decisions-tech-stack.md← tech stack decision
│   └── tests/                 ← Python reference implementation (earlier)
├── packages/
│   └── rules-core/            ← rule core (pure TS, zero runtime deps)
│       ├── src/               ← types / engine / replay / rng
│       └── tests/             ← scenarios + mutation + cross-language diff
├── apps/
│   └── web/                   ← Web host (Vite + plain DOM) ★ playable
│       ├── src/               ← view / style / main
│       ├── tests/e2e/         ← browser acceptance (behaviour, geometry, type, effectiveness)
│       └── screenshots/       ← acceptance screenshots
└── apps/cocos/                ← Cocos Creator host (to be built)
```

## Status

| Module | Status |
|---|---|
| Rule design | ✅ v1.0 frozen |
| Tech stack decision | ✅ Cocos Creator + TypeScript (see `docs/decisions-tech-stack.md`) |
| Rule core (TS) | ✅ 33 scenarios + 8 mutations + 13 diff cases |
| Web host | ✅ Playable, 17 browser acceptance tests |
| Cocos host | ⬜ To do |
| AI opponent | ⬜ To do (core is already decoupled for it) |
| Online play | ✅ Authoritative server + event sourcing + client re-verification |
| Game saves | ✅ Export/import JSON, kernel replay validates bad saves |
| Undo | ✅ Kernel replay based, disabled in online mode |
| Replay | ✅ Step/scrub/speed control, read-only board; open a save file to replay |
| Online export/replay | ✅ History sourced from the server action stream |
| Spectator mode | ✅ No seat taken, cannot move; multiple spectators (cap 10) |
| Spectator view | ✅ Identity badge + roster + read-only marker |
| Auto reconnect | ✅ Exponential backoff (600ms→15s cap) |
| Persistence | ✅ Atomic writes; restart re-derives state from the action stream |
| Archiving | ✅ Keep latest 50; browse with filter/paging/delete and replay over HTTP |
| Mobile | ✅ Phone/tablet/landscape breakpoints, 40px+ tap targets |
| Config | ✅ CLI / env / config-file precedence |
| Smoke test | ✅ `pnpm smoke` runs a full real match (22 checks) |

## Run locally

```bash
pnpm install
pnpm --filter @jiugong/web dev     # open http://127.0.0.1:5180
```

### Tests

```bash
pnpm test:rules                    # core scenarios
pnpm test:mutation                 # core mutation tests
pnpm test:diff                     # cross-language diff (needs Python)
pnpm --filter @jiugong/protocol test  # protocol & replay verification
pnpm --filter @jiugong/server test    # room logic + end-to-end
pnpm --filter @jiugong/web test:e2e  # browser acceptance (needs chromium)
```

## Environment

- Node ≥ 20, pnpm 11 (for the core and the web host)
- Cocos Creator 4.x — to be installed (see docs/decisions-tech-stack.md)
- ~~Unity~~ — superseded by the tech stack decision; the empty template has been removed

## Credits

Rule skeleton derived from [Ultimate Tic-Tac-Toe](https://en.wikipedia.org/wiki/Ultimate_tic-tac-toe), popularized by Ben Orlin in 2013 on [Math with Bad Drawings](https://web.archive.org/web/20210830092027/https://mathwithbaddrawings.com/2013/06/16/ultimate-tic-tac-toe/).

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
