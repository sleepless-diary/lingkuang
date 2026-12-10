import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
s = s.replace("        points: typeof r.points === 'number' ? r.points : (Array.isArray(r.points) ? r.points.length : 0),\n        from:",
              "        points: Array.isArray(r.points) ? r.points.length : Number(r.points) || 0,\n        from:")
p.write_text(s, encoding="utf-8")
print("类型修干净")
