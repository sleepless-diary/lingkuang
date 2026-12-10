import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
s = p.read_text(encoding="utf-8")
old_start = s.index('            jsr = page.evaluate(')
old_end = s.index('            nb = page.evaluate(')
new = """            jsr = page.evaluate("() => window.__lkRunTool('js', { code: 'const xs=[1,2,3], ys=[2,4,6]; let s=0; for(let i=0;i<3;i++) s+=xs[i]+ys[i]; out={sum:s, mean:s/6};' })")
            step("①c-js 能算数并返回 out", "sum" in jsr and "9" in jsr, jsr[:50])
            to = page.evaluate("() => window.__lkRunTool('js', { code: 'while(true){}' })")
            step("①c-js 死循环 4 秒超时", "超时" in to, to[:40])
"""
s = s[:old_start] + new + s[old_end:]
p.write_text(s, encoding="utf-8")
print("guard 单行化")
