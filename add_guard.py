import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
s = p.read_text(encoding="utf-8")
anchor = "            # ② 文本形式的写调用要真的落盘"
add = '''            # ①c js 沙箱 + map_export（第三百九十轮：AI 要能在本地算数据）
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '原样正文一' })", PATH)
            jsr = page.evaluate("() => window.__lkRunTool('js', { code: 'const xs=[1,2,3], ys=[2,4,6];\\nlet s=0; for(let i=0;i<3;i++) s+=xs[i]+ys[i];\\nout={sum:s, mean:s/6};' })")
            step("①c-js 能算数并返回 out", "sum" in jsr and "9" in jsr, jsr[:50])
            to = page.evaluate("() => window.__lkRunTool('js', { code: 'while(true){}' })")
            step("①c-js 死循环 4 秒超时", "超时" in to, to[:40])
            nb = page.evaluate("() => window.__lkRunTool('js', { code: 'fetch(\\"http://x\\")' })")
            step("①c-js 沙箱里没有网络", "没有网络" in nb, nb[:40])

'''
if anchor in s and "①c-js" not in s:
    s = s.replace(anchor, add + anchor, 1)
    p.write_text(s, encoding="utf-8")
    print("guard 步骤已加")
else:
    print("anchor miss 或已加过")
