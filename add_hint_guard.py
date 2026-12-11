import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
s = p.read_text(encoding="utf-8")
anchor = "            # ①c js 沙箱 + map_export（第三百九十轮：AI 要能在本地算数据）"
add = '''            # ①b2 写库前剔系统提示（第三百九十七轮：模型把「工具已经够多了」写进正文）
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '第一段正文。' })", PATH)
            hint = page.evaluate("(p) => window.__lkRunTool('append_doc', { path: p, text: '（这一轮查的资料已经够多了，直接基于上面的内容回答。）\\\\n第二段真内容。' })", PATH)
            got = page.evaluate("(p) => window.__lkRunTool('read', { path: p })", PATH)
            step("①b2-括号提示不写进正文", "够多了" not in got and "第二段真内容" in got, got[-40:])
            only = page.evaluate("(p) => window.__lkRunTool('append_doc', { path: p, text: '（工具轮次用完了，不要再调用工具）' })", PATH)
            step("①b2-只剩提示时拒写", "没写" in only, only[:30])

'''
assert anchor in s and "①b2-括号提示" not in s
s = s.replace(anchor, add + anchor, 1)
p.write_text(s, encoding="utf-8")
print("guard 已加")
