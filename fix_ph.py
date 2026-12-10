import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
s = s.replace("      '      CODE + \"\\\\n;return typeof out === \\\\\"undefined\\\\\" ? null : out;\");',",
              "      '      __LK_CODE__ + \"\\\\n;return typeof out === \\\\\"undefined\\\\\" ? null : out;\");',")
s = s.replace("].join('\\n').replace(\"CODE\", JSON.stringify(code));",
              "].join('\\n').replace('__LK_CODE__', JSON.stringify(code));")
p.write_text(s, encoding="utf-8")
print("placeholder 换成 __LK_CODE__")
