import pathlib, re
p = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
s = p.read_text(encoding="utf-8")
start = s.index("            # ①b2 写库前剔系统提示")
end = s.index("            # ①c js 沙箱")
s = s[:start] + s[end:]
p.write_text(s, encoding="utf-8")
print("把 guard 里那段撤掉（另用独立 probe 验）")
