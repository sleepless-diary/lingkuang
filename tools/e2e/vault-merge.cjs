/* 灵框 · **合并写盘**的线上守卫（第一百四十八轮，2026-11-28）
 *
 *  纯 Node 侧的 `tools/roundtrip/merge.cjs` 测的是函数；这一份测**真的应用 + 真的磁盘文件**：
 *  灵框写盘时必须只动它负责的那一处，用户自己在 Obsidian 里加的东西（tags 缩进列表、
 *  `#备注：` 一节）一个字都不许碰；而且**没变就不写**（mtime 不动 = 启动不再把全库重写一遍）。
 *
 *  前置：`node tools/e2e/seed-md-editor.cjs`
 *  起实例：见 tools/e2e/README.md（默认端口 9359，可用 LK_CDP_PORT 改）
 *  跑：`node tools/e2e/vault-merge.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9359';
const WS_NAME = '测试世界观';
const ENT_FILE = path.join(VAULT, WS_NAME, '_设定', '角色', '银发少女.md');
const NODE_FILE = path.join(VAULT, WS_NAME, '主线', '事件', '王国的建立.md');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const L = (s) => s.split(/\r\n|\n|\r/);
function diffOf(a, b) {
  const x = L(a), y = L(b);
  const out = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push([i + 1, x[i], y[i]]);
  return out;
}

async function main() {
  if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

  let target = null;
  for (let i = 0; i < 120; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  if (!target) { console.log(`FAIL 无法连接 CDP ${PORT}`); process.exit(1); }

  const w = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; });
  let id = 0; const pending = new Map();
  w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); w.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description || ''));
    return r.result?.result?.value;
  };
  const waitFor = async (fn, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };
  const SEL = (n) => `[...document.querySelectorAll('#cx-fields > div')].find((r) => r.firstElementChild?.textContent === ${JSON.stringify(n)})?.querySelector('input,textarea')`;

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`);
  await waitFor(async () => ev(`!!document.querySelector('#cx-doc .lkmd-src')`));

  /* ── ① 没变就不写：把 mtime 推到 2000 年，再让渲染进程重载（= 又走一遍启动补写），mtime 不许动 ──
     判据的对照在 ②：真的有改动时 mtime 必须变、文件必须写。 */
  const OLD = new Date('2000-01-01T00:00:00Z').getTime();
  fs.utimesSync(ENT_FILE, OLD / 1000, OLD / 1000);
  fs.utimesSync(NODE_FILE, OLD / 1000, OLD / 1000);
  const beforeEntText = read(ENT_FILE);
  await ev(`window.location.reload(); true`);
  await sleep(6000);
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`).catch(() => {});
  await waitFor(async () => ev(`!!document.querySelector('#cx-doc .lkmd-src')`));
  check('★1 启动补写不再重写没变的实体（mtime 停在 2000 年）', mtime(ENT_FILE) === OLD, { mtime: mtime(ENT_FILE), old: OLD });
  check('★1b 节点文件同样没被重写', mtime(NODE_FILE) === OLD, { mtime: mtime(NODE_FILE) });
  check('★1c 文件内容逐字节没变', read(ENT_FILE) === beforeEntText, diffOf(beforeEntText, read(ENT_FILE)));

  /* ── ② 改一个字段：只动那一行，tags 缩进列表与 `#备注：` 原样 ── */
  /* ⚠️ 重载之后要等**左树真的画出来**再点 —— 早一步点，点击落在空树上，后面 `SEL('发色')` 就是 undefined */
  await waitFor(async () => ev(`!!document.querySelector('[data-cx-id="e-md-1"]')`));
  await ev(`(() => { const r = document.querySelector('[data-cx-id="e-md-1"]'); if (r) r.click(); return !!r; })()`);
  await waitFor(async () => ev(`!!(${SEL('发色')})`));
  await waitFor(async () => String(await ev(`(${SEL('发色')})?.value ?? ''`)) === '银白');
  const text0 = read(ENT_FILE);
  await ev(`(() => { const el = ${SEL('发色')}; el.value = '墨黑'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const wrote = await waitFor(() => /发色: 墨黑/.test(read(ENT_FILE)), 8000);
  const text1 = read(ENT_FILE);
  const d = diffOf(text0, text1);
  check('★2 改字段确实落盘', wrote, null);
  check('★2b 只变了那一行', d.length === 1 && /发色/.test(String(d[0][2])), d);
  check('★2c tags 的 4 空格缩进列表没被压成一行', text1.includes('\ntags:\n    - 人物\n    - 第一世界\n'), text1.split('\n').slice(0, 10));
  check('★2d 用户自加的 `#备注：` 一节还在', text1.includes('#备注：') && text1.includes('灵框不该动'), null);
  check('★2e mtime 变了（有改动就该写）', mtime(ENT_FILE) !== OLD, mtime(ENT_FILE));

  /* ── ③ 改正文：`#备注：` 仍在，表格不被摊平 ── */
  await ev(`(() => { const t = document.querySelector('#cx-doc .lkmd-src'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
  await send('Input.insertText', { text: '（合并写盘守卫）' });
  await sleep(150);
  await ev(`document.querySelector('#cx-search').focus(); true`);
  const ok3 = await waitFor(() => read(ENT_FILE).includes('（合并写盘守卫）'), 8000);
  const text2 = read(ENT_FILE);
  check('★3 改正文落盘', ok3, null);
  check('★3b `#备注：` 一节没有被正文重写吃掉', text2.includes('#备注：') && text2.includes('灵框不该动'), null);
  check('★3c 表格仍是 Markdown 表格（没被摊成段落）', text2.includes('| 312 | 王国建立 |'), text2.slice(-120));

  const errs = await ev(`window.__errs ?? []`);
  check('★9 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
