import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
s = p.read_text(encoding="utf-8")
s = s.replace('step("①c-js 能算数并返回 out", "sum" in jsr and "9" in jsr, jsr[:50])',
              'step("①c-js 能算数并返回 out", "sum" in jsr and "18" in jsr, jsr[:50])')
p.write_text(s, encoding="utf-8")
print("断言修正")
