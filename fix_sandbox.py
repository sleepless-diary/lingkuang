import pathlib, re
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")
start = s.index("    const src = [")
end = s.index("    ].join('\\n');", start) + len("    ].join('\\n');")
new = """    /* ⚠️ 别在 worker 顶层 `const fetch = …` —— fetch/console 已经是全局绑定，
       顶层再 const 一次是 **SyntaxError**（第三百九十轮踩过）。改成 new Function 传参。 */
    const src = [
      'self.onmessage = () => {',
      '  const __logs = [];',
      '  const __str = (x) => { try { return typeof x === "string" ? x : JSON.stringify(x); } catch (e) { return String(x); } };',
      '  const __console = { log: (...a) => __logs.push(a.map(__str).join(" ")) };',
      '  const __ban = (what) => { throw new Error("沙箱里没有" + what); };',
      '  try {',
      '    const fn = new Function("console", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "self",',
      '      CODE + "\\\\n;return typeof out === \\\\"undefined\\\\" ? null : out;");',
      '    const r = fn(__console, () => __ban("网络"), function () { __ban("网络"); }, function () { __ban("网络"); },',
      '      () => __ban("外部脚本"), {});',
      '    self.postMessage({ ok: true, out: (typeof r === "undefined" ? null : r), logs: __logs.slice(-20) });',
      '  } catch (e) {',
      '    self.postMessage({ ok: false, error: String(e && e.stack ? String(e.stack).split("\\\\n")[0] : e), logs: __logs.slice(-20) });',
      '  }',
      '};',
    ].join('\\n').replace("CODE", JSON.stringify(code));"""
s = s[:start] + new + s[end:]
p.write_text(s, encoding="utf-8")
print("sandbox 重写")
