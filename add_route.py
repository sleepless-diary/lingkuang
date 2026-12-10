import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\remote-server.js")
s = p.read_text(encoding="utf-8")

# 1) opts 里加 mapFieldPath
s = s.replace("const { root, token, port, getState, getGraph, getExtra, onSay, onUndo, onSessions, onApply, onPhoneState } = opts;",
              "const { root, token, port, getState, getGraph, getExtra, onSay, onUndo, onSessions, onApply, onPhoneState, mapFieldPath } = opts;")

# 2) 路由：放在 /api/state 之前
anchor = "      if (url.pathname === '/api/state') {"
route = """      if (url.pathname === '/api/map-field') {
        /* 手机要「原始场」：把打好的 sim-field.bin 直接给它（0.4 MB），AI 用 js 本地算 */
        if (!mapFieldPath) { res.writeHead(404); res.end('no field'); return; }
        fs.readFile(mapFieldPath(), (err, buf) => {
          if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('no field'); return; }
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
          res.end(buf);
        });
        return;
      }

"""
assert anchor in s
s = s.replace(anchor, route + anchor, 1)
p.write_text(s, encoding="utf-8")
print("remote-server 加路由")

m = pathlib.Path(r"F:\Projects\lingkuang-v3\main.js")
t = m.read_text(encoding="utf-8")
# 3) 文件路径常量
old = "function PHONE_STATE_FILE()"
idx = t.index(old)
const_line = "const MAP_FIELD_FILE = () => path.join(app.getPath('userData'), 'sim-field.bin');\n\n"
t = t[:idx] + const_line + t[idx:]
# 4) 传进 createRemoteServer
import re
m2 = re.search(r"createRemoteServer\(\{[^}]*\}\)", t)
print("createRemoteServer 调用:", (m2.group(0)[:200] if m2 else "没找到"))
if m2 and "mapFieldPath" not in m2.group(0):
    call = m2.group(0)
    new_call = call.replace("onPhoneState", "mapFieldPath: MAP_FIELD_FILE, onPhoneState")
    t = t.replace(call, new_call, 1)
    m.write_text(t, encoding="utf-8")
    print("main.js 已接上 mapFieldPath")
