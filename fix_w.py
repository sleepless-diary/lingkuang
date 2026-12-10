import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
s = s.replace('return `已给「${w.name} / ${m.name}」生成', 'return `已给「${wname} / ${m.name}」生成')
p.write_text(s, encoding="utf-8")
print("修 w → wname")
