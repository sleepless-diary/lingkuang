import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
old = "    + '手机屏幕窄：表格最多 3 列，超了改成要点列表；表里每格尽量不超过 12 个字。'"
new = ("    + '手机屏幕窄：表格最多 3 列，超了改成要点列表；表里每格尽量不超过 12 个字。'"
       "\n    + '\\n算东西别在脑子里硬算：map_export(地图名) 先把地图原始坐标导成 JSON，再用 js(code) 在本地跑一段 JS"
       "（离线、4 秒、没有网络，结果赋给 out）。拟合投影、算距离/面积/统计都走这条路。'")
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")
print("提示已加")
