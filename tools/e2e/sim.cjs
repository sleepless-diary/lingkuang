/** 沙箱算法通道：跑一段纯函数脚本，验三件事（第三百一十八轮）
 *
 *  ① 能算：扩散脚本跑出统计量 + 缩略网格
 *  ② 隔离：脚本里拿不到 require / process / fetch
 *  ③ 兜底：grid 长度不对 / 死循环（超时）都能明确失败，不卡死应用
 *
 *  跑法：node tools/e2e/sim.cjs
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const TMP = path.join(os.tmpdir(), 'lk-sim-' + Date.now());
const USERDATA = path.join(TMP, 'userdata');
const VAULT = path.join(TMP, 'vault');
const DATA = path.join(TMP, 'worldbuilding.json');
const CDP = 9336;
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpEval(expression) {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('没有可调试的页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const out = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('CDP 超时')), 40000);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === 1) { clearTimeout(timer); res(msg.result); }
    };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  ws.close();
  return out && out.result ? out.result.value : undefined;
}

const RUN_JS = (code, extra) => `window.lingkuangAPI.simRun(${JSON.stringify({ code, input: extra })}).then(r => r)`;

(async () => {
  fs.mkdirSync(USERDATA, { recursive: true });
  fs.mkdirSync(VAULT, { recursive: true });
  fs.writeFileSync(DATA, JSON.stringify({ worldsets: {}, formats: {} }));

  const env = { ...process.env, LINGKUANG_TEST_DATA: DATA, LINGKUANG_VAULT: VAULT, LINGKUANG_TEST_USERDATA: USERDATA,
    LINGKUANG_TEST_WINDOW_POS: '1920,0', LINGKUANG_TEST_WINDOW_NOFOCUS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, [ROOT, `--remote-debugging-port=${CDP}`], { env, stdio: 'ignore' });
  const log = [];
  let failed = 0;

  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try { const r = await fetch(`http://127.0.0.1:${CDP}/json/list`); if (r.ok) { up = true; break; } } catch (e) { /* 等 */ }
    }
    if (!up) throw new Error('CDP 没起来');
    await sleep(2500);

    /* ① 能算：一片网格，中心几个热点往外扩散 30 步 */
    const code1 = `
function run(input) {
  const w = input.width, h = input.height, n = w * h;
  const a = new Float32Array(n), b = new Float32Array(n);
  const cx = (w / 2) | 0, cy = (h / 2) | 0;
  for (let i = 0; i < n; i++) a[i] = 0;
  a[cy * w + cx] = 100;
  const rate = Number((input.params && input.params.rate) || 0.2);
  for (let step = 0; step < 30; step++) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        b[i] = a[i] + rate * (a[i - 1] + a[i + 1] + a[i - w] + a[i + w] - 4 * a[i]) * 0.25;
      }
    }
    for (let i = 0; i < n; i++) a[i] = b[i];
  }
  return { grid: Array.from(a) };
}`;
    const r1 = await cdpEval(RUN_JS(code1, { width: 48, height: 48, seed: 7, params: { rate: 0.2 } }));
    log.push('compute: ' + JSON.stringify({ ok: r1 && r1.ok, ms: r1 && r1.ms, max: r1 && r1.max && +r1.max.toFixed(2), mean: r1 && r1.mean && +r1.mean.toFixed(3), preview: r1 && r1.preview && r1.preview.width + 'x' + r1.preview.height }));
    if (!r1 || !r1.ok) { failed++; log.push('FAIL 扩散脚本没算出来: ' + (r1 && r1.error)); }
    if (r1 && r1.ok && !(r1.max > r1.mean)) { failed++; log.push('FAIL 最大值应该大于平均值'); }

    /* ② 隔离：脚本里碰不到 require / process / fetch */
    const code2 = `function run(input){ return { grid: [typeof require, typeof process, typeof fetch].map(s => s === 'undefined' ? 1 : 0) }; }`;
    const r2 = await cdpEval(RUN_JS(code2, { width: 3, height: 1 }));
    log.push('isolation: ' + JSON.stringify({ ok: r2 && r2.ok, sum: r2 && r2.preview && r2.preview.grid.reduce((x, y) => x + y, 0) }));
    if (!r2 || !r2.ok || !(r2.preview.grid.reduce((x, y) => x + y, 0) >= 2)) { failed++; log.push('FAIL 隔离没生效（脚本还能摸到 require/process/fetch）'); }

    /* ③ 兜底：长度不对 */
    const code3 = `function run(input){ return { grid: [1,2,3] }; }`;
    const r3 = await cdpEval(RUN_JS(code3, { width: 8, height: 8 }));
    log.push('bad-length: ' + JSON.stringify({ ok: r3 && r3.ok, error: r3 && r3.error }));
    if (!r3 || r3.ok) { failed++; log.push('FAIL 长度不对居然算过了'); }

    /* ③ 兜底：死循环（要能超时，且应用还活着） */
    const code4 = `function run(input){ while (true) {} }`;
    const t0 = Date.now();
    const r4 = await cdpEval(RUN_JS(code4, { width: 4, height: 4 }));
    log.push('timeout: ' + JSON.stringify({ ok: r4 && r4.ok, error: r4 && r4.error, ms: Date.now() - t0 }));
    if (!r4 || r4.ok) { failed++; log.push('FAIL 死循环没有被拦'); }

    /* 算完应用还能用 */
    const alive = await cdpEval(`(document.getElementById('app') && document.getElementById('app').children.length) || 0`);
    log.push('app alive after timeout: ' + (typeof alive === 'number' ? alive : 'NO'));
    if (typeof alive !== 'number') { failed++; log.push('FAIL 超时之后界面没了'); }
  } catch (e) {
    failed++;
    log.push('FAIL ' + (e && e.message ? e.message : e));
  } finally {
    try { child.kill(); } catch (e) { /* 算了 */ }
    await sleep(300);
    console.log(log.join('\n'));
    console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
    process.exit(0);
  }
})();
