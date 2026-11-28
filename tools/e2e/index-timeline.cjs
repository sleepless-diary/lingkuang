/* 灵框 · **索引模式时间线**的线上守卫（第一百四十九轮，2026-11-28）
 *
 *  守的是 `docs/PRODUCT-DECISION-2026-11-28.md` §4：**时间线 = 一个索引文件，节点 = 文件里的一行**。
 *  - 世界根上有一份 `时间线.md`（一行一条）⇒ 那些行就是这条时间线的节点，不需要一堆节点文件；
 *  - 轻节点没有文件；重节点行末带 `[[链接]]`（正文在那边，灵框只保留链接）；
 *  - 改年份 / 改标题 = 只改那一行，别的行逐字节不变。
 *
 *  前置：`node tools/e2e/seed-index-timeline.cjs`
 *  起实例：见 tools/e2e/README.md（默认端口 9360，可用 LK_CDP_PORT 改）
 *  跑：`node tools/e2e/index-timeline.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9360';
const WS_NAME = '测试世界观';
const IDX = path.join(VAULT, WS_NAME, '时间线.md');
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
  const axis = () => ev(`(() => { const ns = [...document.querySelectorAll('.tl__n')]; return { n: ns.length, ids: ns.map((x) => x.dataset.id), names: ns.map((x) => (x.querySelector('.tl__name')?.textContent ?? '').trim()) }; })()`);

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  /* ── ① 世界沙盘上应当出现 4 个节点（3 轻 + 1 重） ── */
  await ev(`document.querySelector('[data-tool="timeline"]')?.click(); true`);
  await waitFor(async () => ((await axis())?.n ?? 0) >= 4);
  const a = await axis();
  check('★1 沙盘上出现 4 个节点（索引里 4 行）', a.n === 4, a);
  check('★2 标题来自索引文件（含「王国的建立」「白色国王」）',
    a.names.some((x) => x.includes('王国的建立')) && a.names.some((x) => x.includes('白色国王')) && a.names.some((x) => x.includes('蚀兽出现')), a.names);
  check('★3 节点 id 是索引 id（`ix-` 开头，没有落成节点文件）', a.ids.every((x) => String(x).startsWith('ix-')), a.ids);

  /* ── ② 设定库里也能看到这 4 条（同一条时间线、同一批节点） ── */
  await ev(`document.querySelector('[data-tool="codex"]')?.click(); true`);
  const NODE_ROWS = `[...document.querySelectorAll('[data-act="node"]')]`;
  const inTree = await waitFor(async () => Number(await ev(`${NODE_ROWS}.filter((r) => String(r.dataset.nid || '').startsWith('ix-')).length`)) >= 4);
  check('★4 设定库左树里有这 4 条索引节点', inTree,
    await ev(`${NODE_ROWS}.filter((r) => String(r.dataset.nid || '').startsWith('ix-')).length`));

  /* ── ③ 点中一条索引节点 → 属性面板 ⇒ 改标题（走真输入框）：索引文件里那一行跟着改 ── */
  const picked = await ev(`(() => {
    const hit = [...document.querySelectorAll('[data-act="node"]')].find((r) => (r.textContent || '').includes('王国的建立'));
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => String(await ev(`document.querySelector('#cx-nodepath')?.textContent ?? ''`)).includes('时间线'));
  const panelRows = await ev(`[...document.querySelectorAll('#cx-props .ed-props > div')].map((r) => (r.firstElementChild?.textContent || '').trim())`);
  check('★5 点中索引节点后面板出现（标题 / 时间 / 精度 …）',
    picked === true && Array.isArray(panelRows) && panelRows.includes('标题') && panelRows.includes('时间'), panelRows);

  const before = read(IDX);
  const renamed = await ev(`(() => {
    const rows = [...document.querySelectorAll('#cx-props .ed-props > div')];
    const r = rows.find((x) => (x.firstElementChild?.textContent || '').trim() === '标题');
    const el = r && r.querySelector('input,textarea');
    if (!el) return false;
    el.value = '王国的建立·改';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const okRename = await waitFor(() => /312年：王国的建立·改/.test(read(IDX)), 8000);
  const afterRename = read(IDX);
  check('★6 改标题写回索引文件的那一行', renamed && okRename, { renamed, text: afterRename.split('\n').find((l) => l.includes('改名')) });
  check('★7 只变了那一行（其余行逐字节不变）', diffOf(before, afterRename).length === 1, diffOf(before, afterRename));

  /* ── ④ 改年份（属性面板的「时间」是 scrub 控件，e2e 拖不动 ⇒ 走同一个 IPC、同一份节点形状）── */
  const okYear = await ev(`(async () => {
    const r = await window.lingkuangAPI.vaultWrite(${JSON.stringify(WS_NAME)}, '时间线', {
      id: 'ix-probe', title: '王国的建立·改', year: 400,
      indexFile: ${JSON.stringify(IDX)}, indexTitle: '王国的建立·改',
    });
    return !!(r && r.ok);
  })()`);
  const okYearText = await waitFor(() => /400年：王国的建立·改/.test(read(IDX)), 8000);
  const afterYear = read(IDX);
  check('★8 改年份写回同一行（`312年` → `400年`）', okYear && okYearText, { text: afterYear.split('\n').find((l) => l.includes('改名')) });
  check('★9 区间行与重节点行的链接都还在', afterYear.includes('870—913年：白色国王') && afterYear.includes('[[第二次蚀渊入侵]]'), null);
  check('★10 tags 与面包屑原样', afterYear.includes('    - 历史') && afterYear.includes('    - 测试世界观'), null);

  const errs = await ev(`window.__errs ?? []`);
  check('★11 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  /* ── ⑤ 重节点：行末 `[[链接]]` 指过去的那份笔记 —— 正文从它读，改完写回它，索引行不动 ── */
  const NOTE = path.join(VAULT, WS_NAME, '第二次蚀渊入侵.md');
  const pickHeavy = await ev(`(() => {
    const hit = [...document.querySelectorAll('[data-act="node"]')].find((r) => (r.textContent || '').includes('第二次蚀渊入侵'));
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => String(await ev(`document.querySelector('#cx-doc .lkmd-src')?.value ?? ''`)).includes('北方裂口'));
  const docText = String(await ev(`document.querySelector('#cx-doc .lkmd-src')?.value ?? ''`));
  check('★12 重节点的正文来自行末链接指的那份笔记',
    pickHeavy === true && docText.includes('北方裂口') && docText.includes('三座城被吞'), docText.slice(0, 60));

  const idxBefore = read(IDX);
  const noteBefore = read(NOTE);
  await ev(`(() => { const t = document.querySelector('#cx-doc .lkmd-src'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
  await send('Input.insertText', { text: '（重节点守卫）' });
  await sleep(150);
  await ev(`document.querySelector('#cx-search')?.focus(); true`);
  const wrote = await waitFor(() => read(NOTE).includes('（重节点守卫）'), 8000);
  const noteAfter = read(NOTE);
  check('★13 改正文写回那份笔记', wrote, noteAfter.slice(-60));
  check('★14 索引文件一个字节没动', read(IDX) === idxBefore, diffOf(idxBefore, read(IDX)));
  check('★15 笔记里没有长出 `#正文：` 副本（整段替换而不是追加）',
    !noteAfter.includes('#正文：') && noteAfter.includes('第二次蚀渊入侵') && diffOf(noteBefore, noteAfter).length === 1,
    diffOf(noteBefore, noteAfter));

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
