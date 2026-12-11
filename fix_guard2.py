import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
s = p.read_text(encoding="utf-8")
old = '''            # ①b2 写库前剔系统提示（第三百九十七轮：模型把「工具已经够多了」写进正文）
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '第一段正文。' })", PATH)'''
new = '''            # ①b2 写库前剔系统提示（第三百九十七轮：模型把「工具已经够多了」写进正文）
            # 先等状态到位（开机拉取是异步的，直接调工具可能还没数据）
            for _ in range(20):
                r0 = page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '第一段正文。' })", PATH)
                if "没找到" not in r0:
                    break
                page.wait_for_timeout(200)'''
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")
print("加等待重试")
