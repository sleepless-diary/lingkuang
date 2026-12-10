import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 钩子 __lkTurn.run 同步化：异步工具（js）在钩子里返回提示字符串
s = s.replace("  run: (n, a) => runTool(n, a),",
              "  run: (n, a) => { const r = runTool(n, a); return typeof r === 'string' ? r : '（这个工具是异步的，钩子里只能同步调）'; },")

# paths 段没有 name 字段（PathItem 只有 points）
s = s.replace("        name: r.name,\n        points: Array.isArray(r.points) ? r.points.length : 0,\n        from:",
              "        points: Array.isArray(r.points) ? r.points.length : 0,\n        from:")

# 工具循环里 await
s = s.replace("        const out = runTool(c.name, c.args);",
              "        const out0 = runTool(c.name, c.args);\n        const out = typeof out0 === 'string' ? out0 : await out0;")
p.write_text(s, encoding="utf-8")
print("ok")
