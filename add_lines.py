import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# map_export：补 lines / terrain / 单位说明 / 区域抽样点（第三百九十一轮）
old = "    if (truncated.length) payload.truncated = truncated.join('、') + '（调大 limit 或分 parts 取）';"
new = """    if (parts.includes('lines')) {
      const all = m.lines || [];
      payload.lines = all.slice(0, lim).map((ln) => ({
        kind: ln.kind || 'line',
        points: Array.isArray(ln.points) ? ln.points.length : 0,
        sample: Array.isArray(ln.points) ? ln.points.slice(0, 60).map((q) => [r2(q[0]), r2(q[1])]) : [],
      }));
      if (all.length > lim) truncated.push(`矢量线 ${all.length - lim} 条`);
    }
    if (m.terrain) payload.terrain = m.terrain;
    /* 单位说明：标记是像素；区域/矢量线是**归一化 0~1**（桌面端为了省体积抽稀过）。
       混着用会算错，所以直接写在数据里（第三百九十一轮）。 */
    payload.units = {
      markers: 'pixel（0..width / 0..height）',
      regions: 'normalized 0..1（乘以 width/height 得到像素）',
      lines: 'normalized 0..1（sample 只是前 60 个点）',
    };
    if (truncated.length) payload.truncated = truncated.join('、') + '（调大 limit 或分 parts 取）';"""
assert old in s
s = s.replace(old, new, 1)

# 默认 parts 也带上 lines
s = s.replace("      : ['markers', 'regions', 'paths'];", "      : ['markers', 'regions', 'paths', 'lines'];")
# 工具描述补 lines
s = s.replace("description: '把一张地图的原始数据导成 JSON（标记/区域/路径的坐标），给 js 工具做数据处理用。'",
              "description: '把一张地图的原始数据导成 JSON（标记 / 区域 / 路径 / 矢量线 / 地形），给 js 工具做数据处理用。'")
p.write_text(s, encoding="utf-8")
print("map_export 补 lines/terrain/units")
