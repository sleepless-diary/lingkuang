/** 快速确认测试实例的界面真的渲染出来了（不是白窗） */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const TMP = path.join(os.tmpdir(), 'lk-smoke-' + Date.now());
const CDP = 9337;
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalIn(re) {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const out = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('cdp timeout')), 15000);
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id === 1) { clearTimeout(t); res(m.result); } };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: re, returnByValue: true } }));
  });
  ws.close();
  return out.result && out.result.value;
}

(async () => {
  fs.mkdirSync(path.join(TMP, 'userdata'), { recursive: true });
  fs.mkdirSync(path.join(TMP, 'vault'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'worldbuilding.json'), JSON.stringify({ worldsets: {}, formats: {} }));
  const env = { ...process.env, LINGKUANG_TEST_DATA: path.join(TMP, 'worldbuilding.json'), LINGKUANG_VAULT: path.join(TMP, 'vault'),
    LINGKUANG_TEST_USERDATA: path.join(TMP, 'userdata'), LINGKUANG_TEST_WINDOW_POS: '1920,0', LINGKUANG_TEST_WINDOW_NOFOCUS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, [ROOT, `--remote-debugging-port=${CDP}`], { env, stdio: 'ignore' });
  try {
    for (let i = 0; i < 40; i++) { await sleep(500); try { const r = await fetch(`http://127.0.0.1:${CDP}/json/list`); if (r.ok) break; } catch (e) { /* 等 */ } }
    await sleep(3000);
    console.log(JSON.stringify(await evalIn(`({ href: location.href, title: document.title, ready: document.readyState,
      bodyKids: document.body.children.length, html: document.body.innerHTML.slice(0, 120) })`)));
  } finally {
    try { child.kill(); } catch (e) { /* 算了 */ }
    await sleep(300);
    process.exit(0);
  }
})();
