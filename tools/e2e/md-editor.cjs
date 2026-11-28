/* 正文档 = **Markdown 源码 + 预览** 的守卫（第一百四十六轮，2026-11-28）
 *
 *  守的是 `docs/PRODUCT-DECISION-2026-11-28.md` §6 那条纪律：
 *  **往返不改写** —— 打开再保存，没打字就逐字节不变；打了两个字，文件里也只该多那两个字。
 *  这条纪律就是 tiptap 被换下来的原因（它会把表格摊成段落、把 `[[双链]]` 转义）。
 *
 *  前置：`node tools/e2e/seed-md-editor.cjs`（播两个实体 + 一个节点，正文里带表格/双链/列表/行内代码）
 *  起实例：见 tools/e2e/README.md（默认端口 9358，可用 LK_CDP_PORT 改）
 *  跑：`node tools/e2e/md-editor.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9358';
const WS_NAME = '测试世界观';
const ENT = (name) => path.join(VAULT, WS_NAME, '_设定', '角色', `${name}.md`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

/* 行级差异：返回 [i, 旧行, 新行] 的列表（只看内容行，忽略尾部空行） */
function diffLines(a, b) {
  const x = a.split(/\r\n|\n/); while (x.length && x[x.length - 1] === '') x.pop();
  const y = b.split(/\r\n|\n/); while (y.length && y[y.length - 1] === '') y.pop();
  const out = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push([i, x[i], y[i]]);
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
  const pick = (name) => ev(`(() => { const r = document.querySelector('[data-cx-id="${name === '银发少女' ? 'e-md-1' : 'e-md-2'}"]'); if (!r) return false; r.click(); return true; })()`);
  const SRC = `document.querySelector('#cx-doc .lkmd-src')`;
  const VAL = `(${SRC})?.value ?? null`;

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`);
  await waitFor(async () => ev(`!!${SRC}`));
  check('★0 设定库打开后正文框存在（`.lkmd-src` = textarea）', !!await ev(`!!${SRC} && ${SRC}.tagName === 'TEXTAREA'`), await ev(`${SRC}?.tagName ?? null`));

  /* ── ① 选中第一条实体：正文必须是种子那份（逐字节） ── */
  await pick('银发少女');
  await waitFor(async () => String(await ev(VAL) ?? '').includes('石桥上'));
  const file0 = read(ENT('银发少女'));
  const body0 = file0.slice(file0.indexOf('#正文：\n') + '#正文：\n'.length).replace(/\n$/, '');
  const val0 = String(await ev(VAL) ?? '');
  check('★1 正文框内容 = 文件里 `#正文：` 之后那段（逐字节）', val0 === body0, { ui: val0.length, file: body0.length });
  check('★2 表格 / 双链 / 行内代码都在（没被吃掉）',
    val0.includes('| 312 | 王国建立 |') && val0.includes('[[星言]]') && val0.includes('`like_this`'), val0.slice(0, 40));

  /* ── ② 三个模式 ── */
  const modes = await ev(`[...document.querySelectorAll('#cx-doc .lkmd-mode')].map((b) => b.dataset.mdMode).join(',')`);
  const mode0 = await ev(`document.querySelector('#cx-doc.lkmd')?.dataset.mdMode ?? null`);
  const prevHidden0 = await ev(`getComputedStyle(document.querySelector('#cx-doc .lkmd-prev')).display === 'none'`);
  check('★3 三个模式按钮（源码 / 并排 / 预览）且默认源码、预览收起',
    modes === 'src,split,prev' && mode0 === 'src' && prevHidden0 === true, { modes, mode0, prevHidden0 });

  await ev(`document.querySelector('#cx-doc .lkmd-mode[data-md-mode="prev"]').click(); true`);
  await sleep(300);
  const tbl = await ev(`(() => { const p = document.querySelector('#cx-doc .lkmd-prev'); return { rows: p.querySelectorAll('table tr').length, cells: p.querySelectorAll('table td').length, vis: getComputedStyle(p).display !== 'none' }; })()`);
  check('★4 「预览」把表格渲染成真表格（3 行 / 4 格）且预览可见',
    tbl.vis === true && tbl.rows === 3 && tbl.cells === 4, tbl);

  await ev(`document.querySelector('#cx-doc .lkmd-mode[data-md-mode="split"]').click(); true`);
  await sleep(300);
  const both = await ev(`(() => { const s = document.querySelector('#cx-doc .lkmd-src'), p = document.querySelector('#cx-doc .lkmd-prev'); return { s: getComputedStyle(s).display !== 'none', p: getComputedStyle(p).display !== 'none' }; })()`);
  check('★5 「并排」两个面同时在', both.s === true && both.p === true, both);

  /* ── ③ 核心：改一句话，文件里只多那句话 ── */
  await ev(`document.querySelector('#cx-doc .lkmd-mode[data-md-mode="src"]').click(); true`);
  await sleep(200);
  const touched0 = await ev(`(() => { const t = ${SRC}; t.focus(); t.setSelectionRange(t.value.length, t.value.length); return t.value.length; })()`);
  await send('Input.insertText', { text: '补一句。' });
  await sleep(150);
  await ev(`document.querySelector('#cx-search').focus(); true`);   /* 失焦 → flush → 落盘 */
  const saved = await waitFor(() => read(ENT('银发少女')).includes('补一句。'), 8000);
  const file1 = read(ENT('银发少女'));
  const d = diffLines(file0, file1);
  check('★6 打字后确实落盘了', saved, { len0: file0.length, len1: file1.length, touched0 });
  check('★7 **只有最后一行变了**（其余逐字节相同）', d.length === 1 && d[0][2] === (d[0][1] ?? '') + '补一句。', d);
  check('★8 表格 / 双链 / frontmatter 一个符号都没动',
    file1.includes('| 312 | 王国建立 |') && file1.includes('[[星言]]') && file1.includes('`like_this`')
    && file1.startsWith(file0.slice(0, file0.indexOf('#正文：'))), file1.slice(0, 30));

  /* ── ④ 换条目：正文不串文档（编辑器是同一个 textarea 复用的） ── */
  await pick('另一个');
  await waitFor(async () => String(await ev(VAL) ?? '').includes('只属于它自己'));
  const other = String(await ev(VAL) ?? '');
  await pick('银发少女');
  await waitFor(async () => String(await ev(VAL) ?? '').includes('补一句。'));
  const back = String(await ev(VAL) ?? '');
  check('★9 换到另一条再换回来：正文不串、改的那句还在',
    other.includes('只属于它自己') && !other.includes('石桥上') && back.includes('补一句。'), { other: other.slice(0, 20), back: back.slice(-12) });

  const errs = await ev(`window.__errs ?? []`);
  check('★10 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
