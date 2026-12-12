# -*- coding: utf-8 -*-
"""
九宫 Plus · 跨语言差分测试 · Python 侧（独立实现）

用途：
  TS 内核生成一串确定性对局动作 → 交给本脚本 → 用 Python 独立实现复算 →
  比对每一步的落子合法性、宫归属、路由结果、终局判定。

为什么需要：
  1. 防止「把 Python 参考实现（docs/tests/test_rules_engine.py）的 bug 一起搬到 TS 版」
  2. 两份**独立实现**互验，比单份测试更有说服力
  3. 联机对战时客户端/服务器用不同实现时，这就是防错机制

注意：本文件是**独立重写**的第二份实现，不 import 仓库里的 Python 版，
      否则就失去「独立复算」的意义。

输入（stdin JSON）：
  { "initial": {...}, "actions": [ {...} ] }
输出（stdout JSON）：
  { "ok": bool, "steps": [...], "error": str|null, "final": {...} }
"""

import json
import sys

DRAW = 3

BOARD_LINES = [
    (7, 8, 9), (4, 5, 6), (1, 2, 3),
    (7, 4, 1), (8, 5, 2), (9, 6, 3),
    (7, 5, 3), (1, 5, 9),
]

CELL_LINES = [
    (1, 2, 3), (4, 5, 6), (7, 8, 9),
    (1, 4, 7), (2, 5, 8), (3, 6, 9),
    (1, 5, 9), (3, 5, 7),
]


def idx(board, cell):
    return (board - 1) * 9 + (cell - 1)


def is_playable(state, board):
    if state["owners"][board - 1] != 0:
        return False
    return any(state["cells"][idx(board, c)] == 0 for c in range(1, 10))


def cell_line_ok(state, board, line, player):
    return all(state["cells"][idx(board, c)] == player for c in line)


def has_cell_line(state, board, player):
    return any(cell_line_ok(state, board, ln, player) for ln in CELL_LINES)


def has_board_line(state, player):
    return any(all(state["owners"][b - 1] == player for b in line) for line in BOARD_LINES)


def all_done(state):
    return all(o != 0 for o in state["owners"])


def counts(state):
    a = sum(1 for o in state["owners"] if o == 1)
    b = sum(1 for o in state["owners"] if o == 2)
    return a, b


class Illegal(Exception):
    pass


def apply_action(state, action):
    """返回 (new_state, info)。不合规则抛 Illegal。"""
    st = {
        "cells": list(state["cells"]),
        "owners": list(state["owners"]),
        "turn": state["turn"],
        "forced": state["forced"],
        "chooser": state["chooser"],
        "firstMoveDone": state["firstMoveDone"],
    }

    if action["type"] == "designate":
        player = action["player"]
        board = action["board"]
        if st["chooser"] == 0:
            raise Illegal("NO_DESIGNATION_PENDING")
        if st["chooser"] != player:
            raise Illegal("NOT_CHOOSER")
        if not is_playable(st, board):
            raise Illegal("DEAD_BOARD")
        st["forced"] = board
        st["chooser"] = 0
        return st, {"accepted": True, "kind": "designate"}

    # --- drop ---
    board = action["board"]
    cell = action["cell"]
    if st["chooser"] != 0:
        raise Illegal("AWAITING_DESIGNATION")
    if not is_playable(st, board):
        raise Illegal("DEAD_BOARD")
    if st["cells"][idx(board, cell)] != 0:
        raise Illegal("CELL_OCCUPIED")
    if st["forced"] != 0 and board != st["forced"]:
        raise Illegal("FORCED_BOARD_MISMATCH")
    if not st["firstMoveDone"] and board == 5 and cell == 5:
        raise Illegal("FORBIDDEN_FIRST_CELL")

    player = st["turn"]
    st["cells"][idx(board, cell)] = player
    st["firstMoveDone"] = True

    # 子棋盘结算
    if st["owners"][board - 1] == 0:
        if has_cell_line(st, board, player):
            st["owners"][board - 1] = player
        elif all(st["cells"][idx(board, c)] != 0 for c in range(1, 10)):
            st["owners"][board - 1] = DRAW

    # 大棋盘判定
    # 终局时归一化：游戏结束即不存在挂起的路由，forced / chooser 统一置 0
    if has_board_line(st, player):
        st["forced"] = 0
        st["chooser"] = 0
        return st, {"accepted": True, "kind": "win-board-line"}
    if all_done(st):
        a, b = counts(st)
        st["forced"] = 0
        st["chooser"] = 0
        if a > b:
            return st, {"accepted": True, "kind": "win-count"}
        if b > a:
            return st, {"accepted": True, "kind": "win-count"}
        return st, {"accepted": True, "kind": "draw"}

    # 路由
    target = cell
    nxt = 3 - player
    target_owner = st["owners"][target - 1]
    if target_owner == 0 and is_playable(st, target):
        st["forced"] = target
        st["chooser"] = 0
    elif target_owner in (1, 2):
        st["forced"] = 0
        st["chooser"] = target_owner
    else:
        st["forced"] = 0
        st["chooser"] = nxt
    st["turn"] = nxt
    return st, {"accepted": True, "kind": "continue"}


def main():
    payload = json.loads(sys.stdin.read())
    state = payload["initial"]
    steps = []
    error = None

    for seq, action in enumerate(payload["actions"]):
        try:
            state, info = apply_action(state, action)
        except Illegal as e:
            error = "step %d: %s (%s)" % (seq, e, action)
            steps.append({"seq": seq, "accepted": False, "error": str(e)})
            break
        steps.append({
            "seq": seq,
            "accepted": True,
            "kind": info["kind"],
            "owner": state["owners"][action["board"] - 1] if action["type"] == "drop" else None,
            "forced": state["forced"],
            "chooser": state["chooser"],
            "turn": state["turn"],
            "owners": list(state["owners"]),
            "cells": list(state["cells"]),
        })

    out = {
        "ok": error is None,
        "steps": steps,
        "error": error,
        "final": {
            "owners": state["owners"],
            "cells": state["cells"],
            "turn": state["turn"],
            "forced": state["forced"],
            "chooser": state["chooser"],
        },
    }
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
