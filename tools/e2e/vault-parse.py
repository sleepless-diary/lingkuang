# -*- coding: utf-8 -*-
"""守卫：拿真 vault 的 md 跑一遍 parseVault，跟桌面 /api/state 比条目数。

思路：浏览器里调 window.__lkParseVault（真实现），数据从文件系统读出来再塞进去。
这样验的是**真代码**，不是另写一份解析器自嗨。
"""
import json
import os
import sys

import urllib.request
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8")

VAULT = r"F:\lingkuang-vault"
T = "-ieFFpUzS1tuSHJGTAocIoo-"
STATE_URL = "http://127.0.0.1:8789/api/state"
PAGE_URL = f"http://127.0.0.1:8789/?t={T}"
SKIP = {"_原始", ".trash", ".lingkuang", ".obsidian", "assets", "node_modules"}


def read_vault():
    out = []
    for root, dirs, files in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in SKIP]
        for fn in files:
            if not fn.lower().endswith(".md"):
                continue
            p = os.path.join(root, fn)
            rel = os.path.relpath(p, VAULT).replace("\\", "/")
            try:
                out.append({"path": rel, "text": open(p, encoding="utf-8", errors="replace").read()})
            except OSError:
                pass
    return out


def main():
    files = read_vault()
    print(f"vault 读到 {len(files)} 个 md")

    req = urllib.request.Request(STATE_URL, headers={"x-lk-token": T})
    real = json.loads(urllib.request.urlopen(req, timeout=20).read().decode())
    real_count = {w["name"]: len(w["entries"]) for w in real["worlds"]}
    print(f"桌面 state: {len(real_count)} 个世界, 共 {sum(real_count.values())} 条")

    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()
        pg.goto(PAGE_URL, wait_until="networkidle")
        pg.wait_for_timeout(1200)
        local = pg.evaluate(
            """(files) => {
                 const fn = window.__lkParseVault;
                 if (!fn) return { error: 'no __lkParseVault' };
                 const s = fn(files);
                 const out = {};
                 for (const w of s.worlds) out[w.name] = w.entries.length;
                 return { worlds: out, total: s.worlds.reduce((n, w) => n + w.entries.length, 0) };
               }""",
            files,
        )
        b.close()

    if local.get("error"):
        print("失败:", local["error"])
        return 1
    print(f"本地 parseVault: {len(local['worlds'])} 个世界, 共 {local['total']} 条")

    ok = True
    for name, n in sorted(local["worlds"].items()):
        m = real_count.get(name)
        flag = "✓" if m == n else "✗"
        if m != n:
            ok = False
        print(f"  {flag} {name}: 本地 {n} | 桌面 {m}")
    for name in sorted(real_count):
        if name not in local["worlds"]:
            print(f"  ✗ {name}: 本地缺这个世界（桌面 {real_count[name]}）")
            ok = False
    print("结果:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
