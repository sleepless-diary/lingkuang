import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
anchor = "  {\n    type: 'function',\n    function: {\n      name: 'memo',"
add = """  {
    type: 'function',
    function: {
      name: 'js',
      description: '跑一段 JavaScript 做数据处理（手机本地、离线）：算投影/拟合/距离/面积/统计都行。'
        + '没有网络、没有 DOM、没有文件，4 秒超时。'
        + '约定：把最终结果赋给 out（任意能 JSON.stringify 的值）；中间量用 console.log 看。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '要执行的 JS 源码（最后给 out 赋值）' },
        },
        required: ['code'],
      },
    },
  },
"""
assert anchor in s, "anchor 未命中"
s = s.replace(anchor, add + anchor, 1)
p.write_text(s, encoding="utf-8")
print("js tool 已插入")
