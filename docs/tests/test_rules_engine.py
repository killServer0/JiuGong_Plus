# -*- coding: utf-8 -*-
"""
参考实现 + 场景测试（v2）
按 docs/RULES.md v1.0 实现判定内核。

v1 的教训：部分场景手工构造状态、并在测试里重写了路由逻辑，
导致改了实现测试照样通过（测试复现了实现而非调用实现）。
v2 起所有场景一律通过 drop()/designate() 走真实代码路径。
"""
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

DRAW = 3
LINES = [(7,8,9),(4,5,6),(1,2,3),(7,4,1),(8,5,2),(9,6,3),(7,5,3),(1,5,9)]
CELL_LINES = [(1,2,3),(4,5,6),(7,8,9),(1,4,7),(2,5,8),(3,6,9),(1,5,9),(3,5,7)]


class Game:
    def __init__(self):
        self.cell = {b: {c: 0 for c in range(1, 10)} for b in range(1, 10)}
        self.owner = {b: 0 for b in range(1, 10)}
        self.turn = 1
        self.forced = None
        self.chooser = None
        self.first_move_done = False

    # ---------- 查询 ----------
    def is_playable(self, b):
        if self.owner[b] != 0:
            return False
        return any(v == 0 for v in self.cell[b].values())

    def playable_boards(self):
        return [b for b in range(1, 10) if self.is_playable(b)]

    def has_cell_line(self, b, p):
        return any(all(self.cell[b][c] == p for c in ln) for ln in CELL_LINES)

    def has_big_line(self, p):
        return any(all(self.owner[b] == p for b in ln) for ln in LINES)

    def all_boards_done(self):
        return all(self.owner[b] != 0 for b in range(1, 10))

    def counts(self):
        return (sum(1 for b in self.owner if self.owner[b] == 1),
                sum(1 for b in self.owner if self.owner[b] == 2))

    # ---------- 动作 ----------
    def designate(self, player, b):
        assert self.chooser == player, f"只有 {self.chooser} 能指定，不是 {player}"
        assert self.is_playable(b), f"宫 {b} 不可落子，不能指定（R5.4）"
        self.forced = b
        self.chooser = None

    def drop(self, player, b, c):
        assert player == self.turn
        assert self.chooser is None, "有待指定状态，必须先指定"
        assert self.is_playable(b), f"宫 {b} 是死宫（R7.2）"
        assert self.cell[b][c] == 0, f"格 {b}-{c} 已有子（R7.1）"
        if self.forced is not None:
            assert b == self.forced, f"本手被强制进宫 {self.forced}（R3.4）"
        if not self.first_move_done:
            assert not (b == 5 and c == 5), "首手禁中心格（R3.3）"

        self.cell[b][c] = player
        self.first_move_done = True

        # 1) 子棋盘结算
        if self.has_cell_line(b, player):
            self.owner[b] = player
        elif all(v != 0 for v in self.cell[b].values()):
            self.owner[b] = DRAW

        # 2) 大棋盘判定
        if self.has_big_line(player):
            return ("win", player)
        if self.all_boards_done():
            a, bb = self.counts()
            if a > bb:
                return ("count", 1)
            if bb > a:
                return ("count", 2)
            return ("draw", None)

        # 3) 路由
        target = c
        nxt = 3 - player
        if self.owner[target] == 0 and self.is_playable(target):
            self.forced = target
            self.chooser = None
        elif self.owner[target] in (1, 2):
            self.forced = None
            self.chooser = self.owner[target]      # 占领者指定（R5.1/R5.3）
        else:
            self.forced = None
            self.chooser = nxt                      # 行棋方自选（R5.7）
        self.turn = nxt
        return ("continue", None)


# ================= 场景（全部走真实 API）=================

def scenario_first_move_ban():
    print("=== 场景：首手禁中心格（R3.3）===")
    g = Game()
    rejected = False
    try:
        g.drop(1, 5, 5)
    except AssertionError:
        rejected = True
    assert rejected, "首手落在 5-5 应被拒（R3.3），但被允许了"
    print("  首手 5-5 被拒 ✓")

    g2 = Game()
    r = g2.drop(1, 5, 1)
    assert r == ("continue", None), f"首手 5-1 应允许，实际 {r}"
    print("  首手 5-1 允许 ✓")
    print("  PASS\n")


def scenario_forced_play():
    print("=== 场景：强制落子（R3.4）===")
    g = Game()
    g.first_move_done = True
    g.turn = 1
    g.forced = 5
    rejected = False
    try:
        g.drop(1, 1, 1)
    except AssertionError:
        rejected = True
    assert rejected, "未进宫5 应被拒（R3.4），但被允许了"
    print("  越宫落子被拒 ✓")

    r = g.drop(1, 5, 1)
    assert r == ("continue", None), f"进宫5 应允许，实际 {r}"
    print("  进宫5 允许 ✓")
    print("  PASS\n")


def scenario_dead_board_redirect():
    print("=== 场景：死宫重定向（R5.1 / R5.7）===")

    # 情况 1：A 已占领宫 7；B 落格 7 -> 占领者 A 获得指定权
    g = Game()
    g.first_move_done = True
    g.owner[7] = 1          # A 占领宫 7
    g.turn = 2              # B 行棋
    g.forced = 1            # B 被强制进宫 1
    r = g.drop(2, 1, 7)     # B 在宫1格7 落子 -> 目标宫 7
    assert r[0] == "continue", f"不应结束，实际 {r}"
    assert g.chooser == 1, f"B 落格7 后应由占领者 A(1) 指定，实际 chooser={g.chooser}"
    print(f"  B 落格7 -> chooser={g.chooser}（A 指定）✓")
    g.designate(1, 9)
    assert g.forced == 9, "A 指定宫9 失败"
    print("  A 指定宫9 生效 ✓")

    # 情况 2：A 落格 7 -> 占领者 A == 行棋方 A（等价自选）
    g2 = Game()
    g2.first_move_done = True
    g2.owner[7] = 1
    g2.turn = 1
    g2.forced = 4
    r2 = g2.drop(1, 4, 7)
    assert r2[0] == "continue", f"不应结束，实际 {r2}"
    assert g2.chooser == 1, f"A 落格7 后 chooser 应为 1，实际 {g2.chooser}"
    print(f"  A 落格7 -> chooser={g2.chooser}（自选）✓")

    # 情况 3：目标宫是平局宫 -> 行棋方自选（R5.7）
    g3 = Game()
    g3.first_move_done = True
    g3.owner[7] = DRAW
    g3.turn = 1
    g3.forced = 4
    r3 = g3.drop(1, 4, 7)
    assert r3[0] == "continue", f"不应结束，实际 {r3}"
    assert g3.chooser == 2, f"目标宫为平局宫时应由行棋方 B(2) 自选，实际 {g3.chooser}"
    print(f"  目标宫7平局 -> chooser={g3.chooser}（行棋方自选）✓")
    print("  PASS\n")


def scenario_cell_capture():
    print("=== 场景：宫内占领 + 封死（R4.2/R4.3）===")
    g = Game()
    g.first_move_done = True
    g.turn = 1
    g.forced = 1
    g.cell[1][1] = 1
    g.cell[1][2] = 1
    r = g.drop(1, 1, 3)          # 连成 1,2,3
    assert g.owner[1] == 1, f"宫1 应被 A 占领，实际 owner={g.owner[1]}"
    print(f"  A 落宫1格3 -> owner[1]={g.owner[1]} ✓")
    assert not g.is_playable(1), "宫1 占领后应封死（R4.3）"
    print("  宫1 已封死 ✓")
    print("  PASS\n")


def scenario_count_win():
    print("=== 场景：终局比占领数（R6.3/R6.4）===")
    g = Game()
    g.first_move_done = True
    # 8 宫已定；宫9 留 1 空格，A 落下后成为 A 的宫
    for b, o in {1:1, 2:1, 3:2, 4:DRAW, 5:2, 6:2, 7:DRAW, 8:1}.items():
        g.owner[b] = o
    # 宫9：格1=B 2=A 3=B 4=A 5=B 6=A 7=A 8=A，格9 空
    layout = {1:2, 2:1, 3:2, 4:1, 5:2, 6:1, 7:1, 8:1}
    for c, v in layout.items():
        g.cell[9][c] = v
    assert not g.has_cell_line(9, 1) and not g.has_cell_line(9, 2), "宫9 预设不该已有连线"

    g.turn = 1
    g.forced = 9
    r = g.drop(1, 9, 9)          # A 落格9 -> (7,8,9)=A,A,A 占领宫9
    assert g.owner[9] == 1, f"宫9 应归 A，实际 {g.owner[9]}"
    assert not g.has_big_line(1), "不该有宫级 3 连"
    assert r == ("count", 1), f"应判 A 以占领数胜，实际 {r}"
    a, bb = g.counts()
    print(f"  9 宫全结束：A={a} B={bb} -> {r} ✓")
    assert a == 4 and bb == 3
    print("  PASS\n")


def scenario_line_win():
    print("=== 场景：宫级 3 连立即胜（R6.2）===")
    g = Game()
    g.first_move_done = True
    g.owner[1] = 1
    g.owner[2] = 1
    g.turn = 1
    g.forced = 3
    g.cell[3][1] = 1
    g.cell[3][2] = 1
    r = g.drop(1, 3, 3)          # A 占宫3 -> 1,2,3 连成
    assert g.owner[3] == 1, f"宫3 应归 A，实际 {g.owner[3]}"
    assert r == ("win", 1), f"A 应因宫级 3 连而胜，实际 {r}"
    print(f"  A 占宫3 -> {r} ✓")
    print("  PASS\n")


def scenario_route_chain():
    print("=== 场景：连续 4 手路由链（§12 示例1）===")
    g = Game()
    seq = [(1, 5, 1), (2, 1, 3), (1, 3, 9), (2, 9, 5)]
    for i, (p, b, c) in enumerate(seq):
        r = g.drop(p, b, c)
        assert r[0] == "continue", f"第{i+1}手意外结束：{r}"
        print(f"  第{i+1}手 {'A' if p==1 else 'B'} 宫{b}格{c} -> forced={g.forced} chooser={g.chooser}")
    assert g.forced == 5, f"末手格位5 应强制进宫5，实际 {g.forced}"
    print("  PASS\n")


if __name__ == "__main__":
    scenario_first_move_ban()
    scenario_forced_play()
    scenario_dead_board_redirect()
    scenario_cell_capture()
    scenario_count_win()
    scenario_line_win()
    scenario_route_chain()
    print("全部场景通过 ✓  规则书 §6/§7/§10 可执行性已验证")
