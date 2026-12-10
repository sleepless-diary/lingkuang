import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 1) runTool 允许返回 Promise（js 是异步）
old_sig = "function runTool(name: string, args: Record<string, unknown>): string {"
new_sig = """/** 沙箱：在 Blob Worker 里跑一段 JS —— 离线、无网络、无 DOM、4 秒超时。
 *  约定：代码把结果赋给 `out`；返回 {ok, out, logs} 或 {ok:false, error}。 */
function runJsSandbox(code: string, ms = 4000): Promise<{ ok: boolean; out?: unknown; logs?: string[]; error?: string }> {
  return new Promise((resolve) => {
    let worker: Worker | null = null;
    let done = false;
    let url = '';
    const finish = (v: { ok: boolean; out?: unknown; logs?: string[]; error?: string }): void => {
      if (done) return;
      done = true;
      try { worker?.terminate(); } catch (e) { /* 已经死了 */ }
      if (url) URL.revokeObjectURL(url);
      resolve(v);
    };
    const timer = window.setTimeout(() => finish({ ok: false, error: '超时（4 秒）—— 别写死循环' }), ms);
    const src = [
      'const __logs = [];',
      'const console = { log: (...a) => __logs.push(a.map((x) => { try { return typeof x === "string" ? x : JSON.stringify(x); } catch (e) { return String(x); } }).join(" ")) };',
      'const fetch = () => { throw new Error("沙箱里没有网络"); };',
      'const XMLHttpRequest = function () { throw new Error("沙箱里没有网络"); };',
      'const WebSocket = function () { throw new Error("沙箱里没有网络"); };',
      'const importScripts = () => { throw new Error("沙箱里不能加载外部脚本"); };',
      'let out;',
      'self.onmessage = () => {',
      '  try {',
      '    (function () {',
      code,
      '    })();',
      '    self.postMessage({ ok: true, out: (typeof out === "undefined" ? null : out), logs: __logs.slice(-20) });',
      '  } catch (e) {',
      '    self.postMessage({ ok: false, error: String(e && e.stack ? String(e.stack).split("\\n")[0] : e), logs: __logs.slice(-20) });',
      '  }',
      '};',
    ].join('\n');
    try {
      const blob = new Blob([src], { type: 'text/javascript' });
      url = URL.createObjectURL(blob);
      worker = new Worker(url);
    } catch (e) {
      window.clearTimeout(timer);
      finish({ ok: false, error: '这个环境不能起 Worker' });
      return;
    }
    worker.onmessage = (ev: MessageEvent) => { window.clearTimeout(timer); finish(ev.data as never); };
    worker.onerror = (ev: ErrorEvent) => { window.clearTimeout(timer); finish({ ok: false, error: String(ev.message || 'worker 出错') }); };
    worker.postMessage('run');
  });
}

function runTool(name: string, args: Record<string, unknown>): string | Promise<string> {"""
assert old_sig in s
s = s.replace(old_sig, new_sig, 1)

# 2) 在 list_maps 之前插入两个 handler
anchor = "  if (name === 'list_maps') {"
handlers = """  if (name === 'map_export') {
    const asked = String(args.world || '').trim();
    const w = (state?.worlds || []).find((x) => x.name === (asked || curWorldName()))
      || (state?.worlds || []).find((x) => (x.maps || []).length);
    if (!w) return '手机这边还没有地图数据。';
    const maps = w.maps || [];
    const want = String(args.name || '').trim();
    const m = want ? maps.find((x) => x.name === want) : maps[0];
    if (!m) return `没有叫「${want}」的地图。现有：${maps.map((x) => x.name).join('、')}`;
    const lim = Math.min(400, Math.max(1, Number(args.limit) || 200));
    const parts = Array.isArray(args.parts) && args.parts.length
      ? (args.parts as unknown[]).map(String)
      : ['markers', 'regions', 'paths'];
    const r2 = (n: number): number => Math.round(n * 100) / 100;
    const payload: Record<string, unknown> = { map: m.name, world: w.name, width: m.width, height: m.height };
    const truncated: string[] = [];
    if (parts.includes('markers')) {
      const all = m.markers || [];
      payload.markers = all.slice(0, lim).map((k) => ({ id: k.id, label: k.label, x: r2(k.x), y: r2(k.y) }));
      if (all.length > lim) truncated.push(`标记 ${all.length - lim} 条`);
    }
    if (parts.includes('regions')) {
      const all = m.regions || [];
      payload.regions = all.slice(0, lim).map((r) => ({
        id: r.id, name: r.name,
        cx: r.cx === undefined ? null : r2(r.cx), cy: r.cy === undefined ? null : r2(r.cy),
        points: Array.isArray(r.points) ? r.points.length : 0,
        bbox: Array.isArray(r.points) && r.points.length
          ? (() => {
            const xs = (r.points as number[][]).map((p) => p[0]);
            const ys = (r.points as number[][]).map((p) => p[1]);
            return [r2(Math.min(...xs)), r2(Math.min(...ys)), r2(Math.max(...xs)), r2(Math.max(...ys))];
          })()
          : null,
      }));
      if (all.length > lim) truncated.push(`区域 ${all.length - lim} 条`);
    }
    if (parts.includes('paths')) {
      const all = m.paths || [];
      payload.paths = all.slice(0, lim).map((r) => ({
        id: r.id, name: r.name,
        points: Array.isArray(r.points) ? r.points.length : 0,
        from: Array.isArray(r.points) && r.points.length ? (r.points[0] as number[]).map(r2) : null,
        to: Array.isArray(r.points) && r.points.length ? (r.points[r.points.length - 1] as number[]).map(r2) : null,
      }));
      if (all.length > lim) truncated.push(`路径 ${all.length - lim} 条`);
    }
    if (truncated.length) payload.truncated = truncated.join('、') + '（调大 limit 或分 parts 取）';
    return JSON.stringify(payload);
  }
  if (name === 'js') {
    const code = String(args.code || '');
    if (!code.trim()) return 'code 是空的。';
    return runJsSandbox(code).then((r) => {
      if (!r.ok) {
        return `跑失败了：${r.error || '未知错误'}${r.logs && r.logs.length ? `\\n日志：\\n${r.logs.join('\\n')}` : ''}`;
      }
      let txt = '';
      try { txt = JSON.stringify(r.out); } catch (e) { txt = String(r.out); }
      if (txt === undefined) txt = 'null';
      const logs = r.logs && r.logs.length ? `\\n日志：\\n${r.logs.join('\\n')}` : '';
      return `结果：${txt.slice(0, 4000)}${logs.slice(0, 800)}`;
    });
  }
"""
assert anchor in s
s = s.replace(anchor, handlers + anchor, 1)
p.write_text(s, encoding="utf-8")
print("runTool 已支持 js / map_export")
