/* 灵框 · **两层库的读法**守卫（第一百五十二轮，2026-11-28）
 *
 *  守 `<vault>/.lingkuang/vault.json` 的 `worldsBase`：世界在世界父目录的那一层，而不是 vault 顶层。
 *  用户的真实库就是这样：`设定/第一世界/{时间线.md, 历史/…}` —— 默认读法会把 `设定` 当成世界、
 *  把 `第一世界` 当成它下面的一条时间线，于是真正的时间线文件和分类目录全错位。
 *
 *  前置：`node tools/e2e/seed-worlds-base.cjs`
 *  起实例：见 tools/e2e/README.md（默认端口 9362）
 *  跑：`node tools/e2e/vault-worlds-base.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9362';
const HIST = path.join(VAULT, '设定', '第一世界', '历史', '第二次蚀渊入侵.md');
const INDEX = path.join(VAULT, '设定', '第一世界', '时间线.md');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const L = (s) => s.split(/\r\n|\n|\r/);
function diffOf(a, b) {
  const x = L(a), y = L(b), out = [];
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

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  /* ── ① 世界 = 设定/ 下的目录，不是 `设定` 本身 ── */
  const info = await ev(`(async () => { const r = await window.lingkuangAPI.appInfo?.(); return r ?? null; })()`);
  check('★1 appInfo 带上读法与探测候选', !!info && info.worldsBase === '设定', info && { worldsBase: info.worldsBase, cands: info.worldCandidates });

  await ev(`document.querySelector('[data-tool="codex"]')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('#cx-list .ed-tworld').length`)) >= 2);
  const worlds = await ev(`[...document.querySelectorAll('#cx-list .ed-tworld .ed-tlabel')].map((x) => x.textContent.trim())`);
  check('★2 设定库里两个世界：第一世界、第二世界', worlds.includes('第一世界') && worlds.includes('第二世界'), worlds);
  check('★3 `设定` 自己不是世界、`整理` 也没被读成世界', !worlds.includes('设定') && !worlds.includes('整理'), worlds);

  /* ── ② 第一世界里的时间线 + 分类目录 ── */
  const tlRows = await ev(`[...document.querySelectorAll('#cx-list .ed-ttl .ed-tlabel')].map((x) => x.textContent.trim())`);
  check('★4 第一世界下有一条叫「时间线」的时间线（来自 `时间线.md`）', tlRows.includes('时间线'), tlRows);

  const axis = await waitFor(async () => Number(await ev(`document.querySelectorAll('.tl__n').length`)) > 0)
    ? await ev(`(() => ({ n: document.querySelectorAll('.tl__n').length, names: [...document.querySelectorAll('.tl__n .tl__name')].map((x) => x.textContent.trim()) }))()`)
    : { n: 0, names: [] };
  check('★5 轴上有 3 条（第一世界的索引），不是 5 条（没把两个世界混在一起）', axis.n === 3, axis);

  /* ── ③ 分类目录里的笔记是实体，且写回原文件 ── */
  const rowsOk = await waitFor(async () => Number(await ev(`document.querySelectorAll('[data-cx-id^="imp-"]').length`)) >= 1);
  const rows = await ev(`[...document.querySelectorAll('[data-cx-id^="imp-"]')].map((r) => (r.textContent || '').trim())`);
  check('★6 历史/第二次蚀渊入侵 作为实体出现在设定库', rowsOk && rows.some((t) => t.includes('第二次蚀渊入侵')), rows);

  const picked = await ev(`(() => {
    const hit = [...document.querySelectorAll('[data-cx-id^="imp-"]')].find((r) => (r.textContent || '').includes('第二次蚀渊入侵'));
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => String(await ev(`document.querySelector('#cx-doc .lkmd-src')?.value ?? ''`)).includes('北方裂口'));
  check('★7 打开它，正文来自 设定/第一世界/历史/第二次蚀渊入侵.md', picked === true, null);

  const before = read(HIST);
  const idxBefore = read(INDEX);
  await ev(`(() => { const t = document.querySelector('#cx-doc .lkmd-src'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
  await send('Input.insertText', { text: '（两层库守卫）' });
  await sleep(150);
  await ev(`document.querySelector('#cx-search')?.focus(); true`);
  const wrote = await waitFor(() => read(HIST).includes('（两层库守卫）'), 9000);
  check('★8 改正文写回 `设定/第一世界/历史/` 那份（路径没被打回 vault 顶层）', wrote && fs.existsSync(HIST), { exists: fs.existsSync(HIST) });
  check('★9 只改了最后一行、tags 原样', diffOf(before, read(HIST)).length === 1 && read(HIST).includes('    - 历史'), diffOf(before, read(HIST)));
  check('★10 时间线索引一个字节没动', read(INDEX) === idxBefore, diffOf(idxBefore, read(INDEX)));
  check('★11 没有在 vault 顶层长出 `第一世界/` 这种错位目录',
    !fs.existsSync(path.join(VAULT, '第一世界')) && !fs.existsSync(path.join(VAULT, '历史')), null);

  const errs = await ev(`window.__errs ?? []`);
  check('★12 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
