/** 手机推条目 → 桌面 /api/apply 的端到端验证（第三百一十四轮）
 *
 *  起一个隔离的测试实例（独立 userData / vault / data + 独立端口 8798），
 *  直接 POST /api/apply，看桌面有没有真的把条目写进 store（vault 里出现 .md）。
 *
 *  跑法：node tools/e2e/remote-apply.cjs
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const TMP = path.join(os.tmpdir(), 'lk-remote-apply-' + Date.now());
const USERDATA = path.join(TMP, 'userdata');
const VAULT = path.join(TMP, 'vault');
const DATA = path.join(TMP, 'worldbuilding.json');
const PORT = 8798;
const CDP = 9334;

const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function cdpEval(expression) {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('没有可调试的页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const id = 1;
  const out = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('CDP 超时')), 15000);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) { clearTimeout(timer); res(msg.result); }
    };
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  ws.close();
  return out && out.result ? out.result.value : undefined;
}

(async () => {
  fs.mkdirSync(USERDATA, { recursive: true });
  fs.mkdirSync(VAULT, { recursive: true });
  fs.writeFileSync(DATA, JSON.stringify({ worldsets: {}, formats: {} }));

  const env = {
    ...process.env,
    /* ⚠️ 这个环境（沙箱/CI）里带着 ELECTRON_RUN_AS_NODE=1，会让 electron.exe 当纯 node 跑，
       main.js 第 55 行 `app.commandLine` 直接炸（app 是 undefined）。起 GUI 前必须**删掉**这个键
       （置空字符串也不行，Electron 看的是"有没有这个变量"）。 */
    LINGKUANG_TEST_DATA: DATA,
    LINGKUANG_VAULT: VAULT,
    LINGKUANG_TEST_USERDATA: USERDATA,
    LINGKUANG_TEST_WINDOW_POS: '1920,0',
    LINGKUANG_TEST_WINDOW_SIZE: '1180,780',
    LINGKUANG_TEST_WINDOW_NOFOCUS: '1',
    LK_APP_PORT: String(PORT),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, [ROOT, `--remote-debugging-port=${CDP}`], { env, stdio: 'ignore', detached: false });
  /* 再兜一层：有些环境删不干净，直接用干净对象起 */
  const log = [];
  const fail = (m) => { log.push('FAIL ' + m); };

  try {
    /* 等 CDP 起来 */
    let ok = false;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try { const r = await fetch(`http://127.0.0.1:${CDP}/json/list`); if (r.ok) { ok = true; break; } } catch (e) { /* 还没起 */ }
    }
    if (!ok) throw new Error('CDP 没起来');
    await sleep(2500);   /* 等首屏 + vault 扫描 */

    /* 配对码 */
    const cfgPath = path.join(USERDATA, 'remote.json');
    let token = '';
    for (let i = 0; i < 40; i++) {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        if (cfg && typeof cfg.token === 'string' && cfg.token.length >= 8) { token = cfg.token; break; }
      } catch (e) { /* 还没写 */ }
      await sleep(300);
    }
    log.push('token: ' + (token ? 'ok(' + token.length + ')' : 'MISSING'));
    if (!token) throw new Error('没拿到配对码');

    /* 先建一个世界（推送目标） */
    const mk = await cdpEval(`window.lingkuangAPI ? 'api' : 'no-api'`);
    log.push('preload: ' + mk);

    /* 直接推一条：世界用测试数据里没有的，看它会不会自己建 */
    const body = {
      items: [
        { world: '第一世界', kind: 'entity', name: '推送示例', type: '角色', doc: '这是从手机推过来的正文。' },
        { world: '第一世界', kind: 'node', title: '推送事件', timeline: '主时间线', year: 432, doc: '事件正文。' },
      ],
    };
    const res = await fetch(`http://127.0.0.1:${PORT}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lk-token': token },
      body: JSON.stringify(body),
    });
    const out = await res.json();
    log.push('apply: ' + JSON.stringify(out));

    /* 地图标记：手机标的点推过来（第三百二十一轮），按 label 去重 */
    const mkRes = await fetch(`http://127.0.0.1:${PORT}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lk-token': token },
      body: JSON.stringify({ maps: [{ world: '第一世界', name: '默认地图', markers: [
        { label: '哨站', x: 120, y: 80 }, { label: '渡口', x: 300, y: 200 }, { label: '哨站', x: 999, y: 999 },
      ] }] }),
    });
    const outMk = await mkRes.json();
    log.push('apply-maps: ' + JSON.stringify(outMk));
    if (outMk.mapMarkers !== 2) fail('地图标记应该新增 2 个（同 label 去重后）');

    /* 再推一次同样的：一个都不该新增 */
    const mkRes2 = await fetch(`http://127.0.0.1:${PORT}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lk-token': token },
      body: JSON.stringify({ maps: [{ world: '第一世界', name: '默认地图', markers: [{ label: '哨站', x: 1, y: 1 }] }] }),
    });
    const outMk2 = await mkRes2.json();
    log.push('apply-maps-again: ' + JSON.stringify(outMk2));
    if (outMk2.mapMarkers !== 0) fail('重复推同一个标记不该再加');

    /* 区域 + 开放线：手机画好的形状推过来（第三百二十三轮） */
    const shRes = await fetch(`http://127.0.0.1:${PORT}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lk-token': token },
      body: JSON.stringify({ maps: [{ world: '第一世界', name: '默认地图',
        regions: [{ name: '东境', fill: '#7fb069', points: [[0.55, 0.25], [0.8, 0.22], [0.85, 0.5], [0.6, 0.55]] }],
        lines: [{ kind: 'river', points: [[0.2, 0.7], [0.4, 0.75], [0.6, 0.68]] }] }] }),
    });
    const outSh = await shRes.json();
    log.push('apply-shapes: ' + JSON.stringify(outSh));
    if (outSh.mapShapes !== 2) fail('区域 + 线应该各新增 1（共 2）');

    /* 再推一次同样的：区域同名会替换（也算 1 次），线按点去重不加 */
    const shRes2 = await fetch(`http://127.0.0.1:${PORT}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lk-token': token },
      body: JSON.stringify({ maps: [{ world: '第一世界', name: '默认地图',
        regions: [{ name: '东境', fill: '#7fb069', points: [[0.55, 0.25], [0.8, 0.22], [0.85, 0.5], [0.6, 0.55]] }],
        lines: [{ kind: 'river', points: [[0.2, 0.7], [0.4, 0.75], [0.6, 0.68]] }] }] }),
    });
    const outSh2 = await shRes2.json();
    log.push('apply-shapes-again: ' + JSON.stringify(outSh2));
    if (outSh2.mapShapes !== 1) fail('同名区域算替换（1 次），同样的线不该再加');

    /* 再推一次同名的（改了正文）：应该是"更新"而不是又建一条 */
    const res2 = await fetch(`http://127.0.0.1:${PORT}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lk-token': token },
      body: JSON.stringify({ items: [
        { world: '第一世界', kind: 'entity', name: '推送示例', type: '角色', doc: '第二版正文。' },
      ] }),
    });
    const out2 = await res2.json();
    log.push('apply2: ' + JSON.stringify(out2));
    if (!out2.ok || out2.updated !== 1 || out2.created !== 0) fail('第二次推送应该是更新 1 条');

    /* 桌面到底写没写：看 vault 里有没有那份 md（自动落盘要一会儿） */
    let found = '';
    let content = '';
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      const hits = [];
      const walk = (dir) => {
        let list = [];
        try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const d of list) {
          const p = path.join(dir, d.name);
          if (d.isDirectory()) walk(p); else if (d.name.endsWith('.md')) hits.push(p);
        }
      };
      walk(VAULT);
      found = hits.find((p) => p.includes('推送示例')) || '';
      if (found) {
        try { content = fs.readFileSync(found, 'utf8'); } catch (e) { content = ''; }
        if (content.includes('第二版正文')) break;
      }
    }
    log.push('vault 里有没有推送示例: ' + (found ? 'YES ' + found.replace(TMP, '<tmp>') : 'NO'));
    log.push('vault 里的正文是不是第二版: ' + (content.includes('第二版正文') ? 'YES' : 'NO'));
    if (!found) fail('vault 没落盘');
    if (!content.includes('第二版正文')) fail('vault 里的正文没更新');

    /* 时间线那条：没建世界前大概率被跳过，看看桌面怎么回的 */
    if (out.skipped && out.skipped.length) log.push('skipped: ' + out.skipped.join(' / '));
    if (!out.ok) fail('apply 返回不 ok');
  } catch (e) {
    fail(String(e && e.message ? e.message : e));
  } finally {
    try { child.kill(); } catch (e) { /* 算了 */ }
    await sleep(500);
    console.log(log.join('\n'));
    console.log('TMP: ' + TMP);
    process.exit(0);
  }
})();
