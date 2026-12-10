import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 工具定义：field_at（按地图归一化坐标取海拔）
anchor = "      name: 'field_load',"
idx = s.index(anchor)
head = s[:idx]
close = head.rindex("    function: {")
insert_at = head.rindex("  {", 0, close)
tool = """  {
    type: 'function',
    function: {
      name: 'field_at',
      description: '查某个地图位置的海拔（归一化 0~1，跟地图坐标系一致）：双线性插值，返回米和「海/陆」。'
        + '放港口、找山口、判断「这里是不是水」时用。可以先 field_load() 一次。',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: '横向 0~1（左→右）' },
          y: { type: 'number', description: '纵向 0~1（上→下）' },
        },
        required: ['x', 'y'],
      },
    },
  },
"""
s = s[:insert_at] + tool + s[insert_at:]

# handler：放在 map_gen 之前
anchor2 = "  if (name === 'map_gen') {"
h = """  if (name === 'field_at') {
    const fx = Number(args.x);
    const fy = Number(args.y);
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) return 'x/y 要是 0~1 的数字。';
    return loadField().then((f) => {
      if (!f) return '还没有原始场：先 field_load()（要电脑那台灵框开着）。';
      const px = Math.max(0, Math.min(f.w - 1.001, fx * f.w - 0.5));
      const py = Math.max(0, Math.min(f.h - 1.001, fy * f.h - 0.5));
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const tx = px - x0;
      const ty = py - y0;
      const at = (xx: number, yy: number): number => f.heights[yy * f.w + xx];
      const v = at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty)
        + at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty;
      const prov = f.prov[y0 * f.w + x0];
      return `(${fx.toFixed(3)}, ${fy.toFixed(3)}) 海拔约 ${Math.round(v)} m，${v > 0 ? '陆地' : '海'}`
        + `${prov !== 255 ? `，省 ${prov}` : ''}（栅格 ${f.w}×${f.h}，±1 格内可能有几十公里误差）`;
    });
  }
"""
assert anchor2 in s
s = s.replace(anchor2, h + anchor2, 1)

# 提示词补一句
old = "之后 js 里直接读 field.heights / field.prov 算海拔分布、坡度、陆地占比、流域之类 —— 比矢量轮廓准。'"
new = ("之后 js 里直接读 field.heights / field.prov 算海拔分布、坡度、陆地占比、流域之类 —— 比矢量轮廓准。'"
       "\n    + '\\n要判断**具体某个点**（港口、山口、渡口）是海是陆、海拔多少：field_at({x,y})，x/y 用地图归一化坐标"
       "（跟 map_export 的坐标同一套）。放港口先查海岸线附近几个点，别凭印象。'")
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")
print("field_at 已加")
