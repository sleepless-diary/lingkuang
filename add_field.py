import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# ── 1) 工具定义：map_field（拉原始场到手机）
anchor_tool = "      name: 'map_export',"
idx = s.index(anchor_tool)
head = s[:idx]
close = head.rindex("    function: {")
insert_at = head.rindex("  {", 0, close)
tool = """  {
    type: 'function',
    function: {
      name: 'field_load',
      description: '把电脑上那张地图的**原始高程场**拉到手机里缓存（512×256、约 0.4 MB），'
        + '之后用 js 直接读 field.heights（Int16 米）+ field.prov（省 id，255=海）做真计算。'
        + '需要电脑那台灵框开着；拉过一次就存在手机里，离线也能用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
"""
s = s[:insert_at] + tool + s[insert_at:]

# ── 2) 解析与缓存（放在 runJsSandbox 之前）
anchor_js = "/** 沙箱：在 Blob Worker 里跑一段 JS"
idx2 = s.index(anchor_js)
helper = """/** 原始高程场：从电脑拉一次，存 IndexedDB（ArrayBuffer），之后离线可用 */
const FIELD_KEY = 'lk-map-field-v1';

function parseField(buf: ArrayBuffer): { w: number; h: number; scale: number; heights: Int16Array; prov: Uint8Array } | null {
  const u8 = new Uint8Array(buf);
  if (u8.length < 25) return null;
  const magic = new TextDecoder().decode(u8.subarray(0, 8));
  if (magic !== 'LKFIELD1') return null;
  const dv = new DataView(buf);
  const w = dv.getUint32(8, true);
  const h = dv.getUint32(12, true);
  const scale = dv.getFloat32(16, true);
  const n = w * h;
  if (u8.length < 20 + n * 2 + n) return null;
  return { w, h, scale, heights: new Int16Array(buf.slice(20, 20 + n * 2)), prov: new Uint8Array(buf.slice(20 + n * 2, 20 + n * 3)) };
}

async function loadField(): Promise<{ w: number; h: number; scale: number; heights: Int16Array; prov: Uint8Array } | null> {
  const hit = idb.get<ArrayBuffer>(FIELD_KEY);
  const cached = hit ? parseField(hit) : null;
  if (cached) return cached;
  try {
    const r = await api('/api/map-field');
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    const f = parseField(buf);
    if (!f) return null;
    void idb.put(FIELD_KEY, buf);
    return f;
  } catch (e) {
    return null;
  }
}

"""
s = s[:idx2] + helper + s[idx2:]
p.write_text(s, encoding="utf-8")
print("field_load 定义与缓存已加")
