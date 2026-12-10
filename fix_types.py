import pathlib, re
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 1) 钩子类型放宽（js 是异步）
s = s.replace(
 "(window as unknown as { __lkRunTool?: (n: string, a: Record<string, unknown>) => string }).__lkRunTool =\n  (n: string, a: Record<string, unknown>) => runTool(n, a);",
 "(window as unknown as { __lkRunTool?: (n: string, a: Record<string, unknown>) => string | Promise<string> }).__lkRunTool =\n  (n: string, a: Record<string, unknown>) => runTool(n, a);")
s = s.replace(
 "  run: (n, a) => runTool(n, a),",
 "  run: (n, a) => runTool(n, a),")

# 2) 地图导出里去掉不存在的 id 字段
s = s.replace("payload.markers = all.slice(0, lim).map((k) => ({ id: k.id, label: k.label, x: r2(k.x), y: r2(k.y) }));",
              "payload.markers = all.slice(0, lim).map((k) => ({ label: k.label, x: r2(k.x), y: r2(k.y) }));")
s = s.replace("        id: r.id, name: r.name,\n        cx:", "        name: r.name,\n        cx:")
s = s.replace("        id: r.id, name: r.name,\n        points: Array.isArray(r.points) ? r.points.length : 0,\n        from:",
              "        name: r.name,\n        points: Array.isArray(r.points) ? r.points.length : 0,\n        from:")
p.write_text(s, encoding="utf-8")
print("修完")
