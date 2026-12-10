import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
# read_map 也报一行矢量线 + 地形，让 AI 一眼知道"地图里到底有什么"
old = "    out.push(m.paths.length"
new = """    out.push(m.lines && m.lines.length
      ? `矢量线（${m.lines.length}）：` + m.lines.slice(0, 6).map((ln) => `${ln.kind || 'line'}(${(ln.points || []).length} 点)`).join('、')
      : '矢量线：没有（所以底图上看不到大陆轮廓）');
    if (m.terrain) out.push(`地形：${m.terrain.style || ''} ${m.terrain.form || ''} 种子 ${m.terrain.seed ?? '-'}`);
    out.push(m.paths.length"""
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")
print("read_map 补矢量线/地形")
