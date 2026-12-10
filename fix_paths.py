import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
s = s.replace("        points: Array.isArray(r.points) ? r.points.length : 0,\n        from:",
              "        points: typeof r.points === 'number' ? r.points : (Array.isArray(r.points) ? r.points.length : 0),\n        from:")
p.write_text(s, encoding="utf-8")
print("paths 计数修好")
