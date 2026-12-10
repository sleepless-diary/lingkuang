import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 3) handler：field_load（放在 map_gen 之前）
anchor = "  if (name === 'map_gen') {"
h1 = """  if (name === 'field_load') {
    const f = await loadField();
    if (!f) return '拉不到原始场：电脑那边的灵框要开着，而且要先把 sim-field.bin 打好（tools/map-import/pack_field.py）。';
    let land = 0;
    let min = 32767;
    let max = -32768;
    for (let i = 0; i < f.heights.length; i += 1) {
      const v = f.heights[i];
      if (v > 0) land += 1;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return `原始场已在手机里：${f.w}×${f.h}，${f.heights.length} 个格点，陆地 ${(land * 100 / f.heights.length).toFixed(1)}%，`
      + `海拔 ${min}~${max} m。用 js 读 field.heights / field.prov 就能算（这一步不要重复调）。`;
  }
"""
assert anchor in s
s = s.replace(anchor, h1 + anchor, 1)

# 4) js 沙箱：把 field 作为第 7 个参数传进去
s = s.replace(
  '      \'    const fn = new Function("console", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "self",\'',
  '      \'    const fn = new Function("console", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "self", "field",\'')
s = s.replace(
  "      () => __ban(\"外部脚本\"), {});",
  "      () => __ban(\"外部脚本\"), {}, __field);")
# 传 __field：在 worker 消息里带上缓存场
s = s.replace("    worker.postMessage('run');", "    worker.postMessage('run');")
p.write_text(s, encoding="utf-8")
print("handler + 参数位已加")
