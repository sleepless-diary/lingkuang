import pathlib
# 提示词
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
old = "（离线、4 秒、没有网络，结果赋给 out）。拟合投影、算距离/面积/统计都走这条路。'"
new = ("（离线、4 秒、没有网络，结果赋给 out）。拟合投影、算距离/面积/统计都走这条路。'"
       "\n    + '\\n要看原始地形：field_load() 把电脑那张图的**高程场**（512×256 int16 米 + 省 id）拉到手机缓存，"
       "之后 js 里直接读 field.heights / field.prov 算海拔分布、坡度、陆地占比、流域之类 —— 比矢量轮廓准。'")
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")

# 守卫：field_load + js 读 field
g = pathlib.Path(r"F:\Projects\lingkuang-v3\tools\e2e\ms-tools.py")
t = g.read_text(encoding="utf-8")
t = t.replace("""            page.route("**/api/**", lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=json.dumps(STATE, ensure_ascii=False)))""",
"""            page.route("**/api/**", lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=json.dumps(STATE, ensure_ascii=False)))
            page.route("**/api/map-field", lambda r: r.fulfill(
                status=200, content_type="application/octet-stream", body=FIELD_BUF))""")
t = t.replace('FORMATS = {', '''import struct

_w, _h = 4, 2
_heights = [100, 200, -50, 300, 400, -600, 700, 50]
_prov = [0, 0, 255, 1, 2, 255, 1, 0]
FIELD_BUF = (b"LKFIELD1" + struct.pack("<II", _w, _h) + struct.pack("<f", 1000.0)
             + struct.pack("<8h", *_heights) + bytes(_prov))

FORMATS = {''')
anchor = "            # ② 文本形式的写调用要真的落盘"
add = '''            # ①d 原始高程场：field_load 拉下来，js 能直接读
            fl = page.evaluate("() => window.__lkRunTool('field_load', {})")
            step("①d-field_load 拉到 4×2 场", "4×2" in fl and "8 个格点" in fl, fl[:50])
            fjs = page.evaluate("() => window.__lkRunTool('js', { code: 'let land=0,maxv=-99999; for(let i=0;i<field.heights.length;i++){const v=field.heights[i]; if(v>0) land++; if(v>maxv) maxv=v;} out={w:field.w,h:field.h,land,maxv};' })")
            step("①d-js 读 field 算出陆地 6 格 / 最高 700", '"land":6' in fjs and '"maxv":700' in fjs, fjs[:60])

'''
if anchor in t and "①d-field_load" not in t:
    t = t.replace(anchor, add + anchor, 1)
    g.write_text(t, encoding="utf-8")
    print("guard 已加")
else:
    print("guard 已有或 anchor 未命中")
