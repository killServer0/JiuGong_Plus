# -*- coding: utf-8 -*-
"""
变异测试：逐个注入缺陷，确认对应场景真的变 FAIL。
如果注入缺陷后仍然全绿，说明测试是假的（复现实现而非验证规则）。
"""
import sys, io, subprocess, tempfile, os, shutil
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

BASE = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.path.join(BASE, 'test_rules_engine.py')
src = open(ENGINE, encoding='utf-8').read()

# 每个变异：(名字, 原文, 替换文, 期望失败的场景关键词)
MUTATIONS = [
    ("M1 首手禁中心格被删除",
     'assert not (b == 5 and c == 5), "首手禁中心格（R3.3）"',
     'pass',
     "首手禁中心格"),

    ("M2 死宫路由权错归行棋方（退化成标准 UTT）",
     'self.chooser = self.owner[target]      # 占领者指定（R5.1/R5.3）',
     'self.chooser = nxt      # BUG: 错归行棋方',
     "死宫重定向"),

    ("M3 平局宫不重定向（漏掉 R5.7）",
     'self.chooser = nxt                      # 行棋方自选（R5.7）',
     'self.chooser = None',
     "死宫重定向"),

    ("M4 终局不比占领数，直接平局（退化成标准 UTT）",
     '''            a, bb = self.counts()
            if a > bb:
                return ("count", 1)
            if bb > a:
                return ("count", 2)
            return ("draw", None)''',
     '''            return ("draw", None)''',
     "终局比占领数"),

    ("M5 占领后宫不封死（漏掉 R4.3）",
     '''        if self.owner[b] != 0:
            return False
        return any(v == 0 for v in self.cell[b].values())''',
     '''        return any(v == 0 for v in self.cell[b].values())''',
     "宫内占领"),

    ("M6 强制落子校验被删除（漏掉 R3.4）",
     'assert b == self.forced, f"本手被强制进宫 {self.forced}（R3.4）"',
     'pass',
     "强制落子"),

    ("M7 宫级 3 连判定被删除（漏掉 R6.1）",
     '''    def has_big_line(self, p):
        return any(all(self.owner[b] == p for b in ln) for ln in LINES)''',
     '''    def has_big_line(self, p):
        return False''',
     "宫级 3 连"),
]

results = []
for name, old, new, expect_kw in MUTATIONS:
    if old not in src:
        results.append((name, "SKIP", f"原文未找到，变异无法应用：{old[:50]!r}"))
        continue

    mutated = src.replace(old, new, 1)
    tmp = os.path.join(BASE, f'_mut_{abs(hash(name))}.py')
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(mutated)

    try:
        p = subprocess.run([sys.executable, tmp], capture_output=True,
                           text=True, encoding='utf-8', errors='replace', timeout=30)
        out = (p.stdout or '') + (p.stderr or '')
        failed = p.returncode != 0
        # 检查失败是否发生在期望的场景
        hit_expected = expect_kw in out
        if failed and hit_expected:
            results.append((name, "OK", "按预期变 FAIL ✓"))
        elif failed and not hit_expected:
            results.append((name, "WEAK", f"变 FAIL 但不是期望场景（期望含 {expect_kw!r}）"))
        else:
            results.append((name, "BAD", "注入缺陷后仍然全绿 —— 测试无效！"))
    finally:
        os.remove(tmp)

print("=== 变异测试结果 ===")
bad = 0
for name, status, msg in results:
    flag = "✓" if status == "OK" else ("!" if status == "WEAK" else "✗")
    if status in ("BAD", "WEAK", "SKIP"):
        bad += 1
    print(f"  {flag} [{status:4s}] {name}")
    print(f"           {msg}")

print()
if bad == 0:
    print(f"全部 {len(results)} 个变异都被对应场景捕获 —— 测试有效 ✓")
else:
    print(f"⚠ 有 {bad} 个变异未被正确捕获，测试存在盲区")
    sys.exit(1)
