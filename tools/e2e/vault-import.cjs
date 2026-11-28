/* 灵框 · **别人的 Obsidian 库当导入**的线上守卫（第一百五十一轮，2026-11-28）
 *
 *  守三件事：
 *   ① 分类目录（`历史/`、`地理/`）**不许**冒充时间线 —— 里面没有带 id 的节点文件；
 *   ② 它们的笔记要进设定库（按目录名当类型），否则那个库在灵框里等于不存在；
 *   ③ 改这些条目的正文要写回**它原来那份文件** —— 不搬到 `_设定/`、不塞 id、不碰用户自己的 tags。
 *
 *  前置：`node tools/e2e/seed-import-vault.cjs`
 *  起实例：见 tools/e2e/README.md（默认端口 9361）
 *  跑：`node tools/e2e/vault-import.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9361';
const WS_NAME = '测试世界观';
const IDX = path.join(VAULT, WS_NAME, '时间线.md');
const HIST = path.join(VAULT, WS_NAME, '历史', '第二次蚀渊入侵.md');
const GEO = path.join(VAULT, WS_NAME, '地理', '启源大陆.md');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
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

  /* ── ① 分类目录没有冒充时间线 ── */
  await ev(`document.querySelector('[data-tool="timeline"]')?.click(); true`);
  await waitFor(async () => ((await ev(`document.querySelectorAll('.tl__n').length`)) ?? 0) >= 3);
  const axis = await ev(`(() => ({ n: document.querySelectorAll('.tl__n').length, names: [...document.querySelectorAll('.tl__n .tl__name')].map((x) => x.textContent.trim()) }))()`);
  check('★1 轴上只有索引里的 3 条（`历史/`、`地理/` 没变成时间线）', axis.n === 3, axis);
  check('★2 三个标题来自 时间线.md', axis.names.some((x) => x.includes('蚀兽出现')) && axis.names.some((x) => x.includes('白色国王')) && axis.names.some((x) => x.includes('第二次蚀渊入侵')), axis.names);

  /* ── ② 分类目录里的笔记进了设定库 ── */
  await ev(`document.querySelector('[data-tool="codex"]')?.click(); true`);
  const rowsOk = await waitFor(async () => Number(await ev(`document.querySelectorAll('[data-cx-id^="imp-"]').length`)) >= 2);
  const rows = await ev(`[...document.querySelectorAll('[data-cx-id^="imp-"]')].map((r) => (r.textContent || '').trim())`);
  check('★3 设定库里出现两条导入条目（历史/第二次蚀渊入侵、地理/启源大陆）', rowsOk && rows.length >= 2, rows);
  check('★4 它们的类型是目录名（树里有「历史」「地理」两枝）',
    await ev(`[...document.querySelectorAll('#cx-list .ed-ttype .ed-tlabel, #cx-list .ed-tlabel')].some((x) => (x.textContent || '').trim() === '历史')`),
    null);

  /* ── ③ 打开导入条目：正文 = 那份笔记 ── */
  const picked = await ev(`(() => {
    const hit = [...document.querySelectorAll('[data-cx-id^="imp-"]')].find((r) => (r.textContent || '').includes('第二次蚀渊入侵'));
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => String(await ev(`document.querySelector('#cx-doc .lkmd-src')?.value ?? ''`)).includes('北方裂口'));
  const docText = String(await ev(`document.querySelector('#cx-doc .lkmd-src')?.value ?? ''`));
  check('★5 正文来自 历史/第二次蚀渊入侵.md', picked === true && docText.includes('北方裂口') && docText.includes('三座城被吞'), docText.slice(0, 50));

  /* ── ④ 改正文：写回原文件，不搬家、不长 `#正文：`、不动 tags ── */
  const noteBefore = read(HIST);
  const idxBefore = read(IDX);
  await ev(`(() => { const t = document.querySelector('#cx-doc .lkmd-src'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
  await send('Input.insertText', { text: '（导入守卫）' });
  await sleep(150);
  await ev(`document.querySelector('#cx-search')?.focus(); true`);
  const wrote = await waitFor(() => read(HIST).includes('（导入守卫）'), 9000);
  const noteAfter = read(HIST);
  check('★6 改正文写回原文件', wrote, noteAfter.slice(-60));
  check('★7 原文件里没有长出 `#正文：` 副本（整段替换）', !noteAfter.includes('#正文：'), noteAfter.split('\n').slice(0, 6));
  check('★8 tags 与标题都原样（只改了最后一行）',
    noteAfter.includes('    - 第一世界') && noteAfter.includes('# 第二次蚀渊入侵') && diffOf(noteBefore, noteAfter).length === 1,
    diffOf(noteBefore, noteAfter));
  check('★9 文件还在 `历史/`，没被搬到 `_设定/历史/`',
    exists(HIST) && !exists(path.join(VAULT, WS_NAME, '_设定', '历史', '第二次蚀渊入侵.md')), null);
  check('★10 时间线索引一个字节没动', read(IDX) === idxBefore, diffOf(idxBefore, read(IDX)));
  check('★11 地理/启源大陆.md 也还在原处', exists(GEO), null);

  /* ── ⑤ 再往下一层的分类目录也得进来（历史/战役/…） ── */
  const NESTED = path.join(VAULT, WS_NAME, '历史', '战役', '白色国王之战.md');
  const nestedRow = await waitFor(async () => Number(await ev(`[...document.querySelectorAll('[data-cx-id^="imp-"]')].filter((r) => (r.textContent || '').includes('白色国王之战')).length`)) >= 1);
  check('★12 `历史/战役/白色国王之战.md` 也进了设定库（分类目录递归一层）', nestedRow, null);

  const nestedBefore = read(NESTED);
  await ev(`(() => {
    const hit = [...document.querySelectorAll('[data-cx-id^="imp-"]')].find((r) => (r.textContent || '').includes('白色国王之战'));
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await waitFor(async () => String(await ev(`document.querySelector('#cx-doc .lkmd-src')?.value ?? ''`)).includes('打了三年'));
  await ev(`(() => { const t = document.querySelector('#cx-doc .lkmd-src'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
  await send('Input.insertText', { text: '（嵌套守卫）' });
  await sleep(150);
  await ev(`document.querySelector('#cx-search')?.focus(); true`);
  const nestedWrote = await waitFor(() => read(NESTED).includes('（嵌套守卫）'), 9000);
  check('★13 嵌套那条的正文写回它自己那份文件', nestedWrote && diffOf(nestedBefore, read(NESTED)).length === 1, diffOf(nestedBefore, read(NESTED)));

  const errs = await ev(`window.__errs ?? []`);
  check('★14 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  /* ── ⑥ 正文里的 `- 键：值` 字段行要读进属性面板（只读） ── */
  await ev(`(() => {
    const hit = [...document.querySelectorAll('[data-cx-id^="imp-"]')].find((r) => (r.textContent || '').includes('第二次蚀渊入侵'));
    if (!hit) return false;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  await sleep(900);
  const fieldVal = (name) => `(() => {
    const rows = [...document.querySelectorAll('#cx-fields > div')];
    const r = rows.find((x) => (x.firstElementChild?.textContent || '').trim() === ${JSON.stringify(name)});
    return r ? (r.querySelector('input,textarea')?.value ?? null) : null;
  })()`;
  const camp = await ev(fieldVal('阵营'));
  const scale = await ev(fieldVal('规模'));
  check('★15 正文里的 `- 阵营：星之国` 读进了属性面板', camp === '星之国', camp);
  check('★16 `- 规模：三城` 也读进来了', scale === '三城', scale);
  check('★17 读字段没有改动那份笔记', read(HIST).includes('- 阵营：星之国') && read(HIST).includes('- 规模：三城'), null);

  /* ── ⑦ 在面板里改一个字段：写回用户自己那种 `- 键：值` 行（不是整段重写） ── */
  await ev(`(() => {
    const rows = [...document.querySelectorAll('#cx-fields > div')];
    const r = rows.find((x) => (x.firstElementChild?.textContent || '').trim() === '阵营');
    const el = r && r.querySelector('input,textarea');
    if (!el) return false;
    el.value = '兽人联邦';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const fieldWrote = await waitFor(() => read(HIST).includes('- 阵营：兽人联邦'), 9000);
  const histAfterField = read(HIST);
  check('★18 改字段写回 `- 阵营：…` 那一行', fieldWrote, histAfterField.split('\n').slice(0, 10));
  check('★19 `- 规模：三城` 没被连带改掉、tags 还在',
    histAfterField.includes('- 规模：三城') && histAfterField.includes('    - 第一世界'), null);
  check('★20 写回没有长出 `#正文：` 副本', !histAfterField.includes('#正文：'), null);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
