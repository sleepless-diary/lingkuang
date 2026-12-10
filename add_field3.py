import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# field_load handler：改成返回 Promise
old_h = """  if (name === 'field_load') {
    const f = await loadField();
    if (!f) return '拉不到原始场：电脑那边的灵框要开着，而且要先把 sim-field.bin 打好（tools/map-import/pack_field.py）。';"""
new_h = """  if (name === 'field_load') {
    return loadField().then((f) => {
    if (!f) return '拉不到原始场：电脑那边的灵框要开着，而且要先把 sim-field.bin 打好（tools/map-import/pack_field.py）。';"""
assert old_h in s
s = s.replace(old_h, new_h, 1)
old_tail = """      + `海拔 ${min}~${max} m。用 js 读 field.heights / field.prov 就能算（这一步不要重复调）。`;
  }
"""
new_tail = """      + `海拔 ${min}~${max} m。用 js 读 field.heights / field.prov 就能算（这一步不要重复调）。`;
    });
  }
"""
assert old_tail in s
s = s.replace(old_tail, new_tail, 1)

# 沙箱：支持传入 field
s = s.replace(
  "function runJsSandbox(code: string, ms = 4000): Promise<{ ok: boolean; out?: unknown; logs?: string[]; error?: string }> {",
  "function runJsSandbox(code: string, ms = 4000, field?: { w: number; h: number; scale: number; heights: Int16Array; prov: Uint8Array } | null): Promise<{ ok: boolean; out?: unknown; logs?: string[]; error?: string }> {")
s = s.replace("      'self.onmessage = () => {',", "      'self.onmessage = (ev) => {',\n      '  const __field = (ev && ev.data && ev.data.field) || null;',")
s = s.replace("    worker.postMessage('run');", "    worker.postMessage({ field: field || null });")

# js handler：先拿缓存场，再跑
s = s.replace("    return runJsSandbox(code).then((r) => {", "    return loadField().then((f) => runJsSandbox(code, 4000, f)).then((r) => {")
p.write_text(s, encoding="utf-8")
print("field 打通")
