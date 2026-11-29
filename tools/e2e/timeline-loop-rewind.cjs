/* 灵框 · 循环升级（第一百六十七轮 · P3）
 *
 *  用户 2026-11-29：「要不要加一个回溯点节点，在回溯点时就是循环开始，然后回溯点可以确定
 *  是否包括自身（无限循环）或者是否包括分支，还是用循环区域的设定」→ 定了：**区域是机制、节点是锚**。
 *
 *  验收：
 *    ★1 建一条区间循环（起=最早事件、终=最晚事件）→ 轴上出现循环带，徽标 2×
 *    ★2 勾「含自身」→ 徽标变「含自身 ⇒ ∞」，并画出闭环虚线 + 箭头（每轮结束又回溯）
 *    ★3 勾「含分支」→ 分叉出来的子泳道，在区间里也出现"随主线重置"的淡色带
 *    ★4 无未捕获异常
 *
 *  前置：node tools/e2e/timeline-loop-rewind.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/timeline-loop-rewind.cjs
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9362';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

function seed(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const dir = path.join(root, '星海', '主线', '事件');
  fs.mkdirSync(dir, { recursive: true });
  const mk = (id, title, year) => fs.writeFileSync(path.join(dir, `${title}.md`), `---
id: ${id}
title: ${title}
year: ${year}
precision: year
type: world_event
---
#描述：
${title}

#正文：
夹具

`, 'utf8');
  mk('n7000000000001', '起点', -500);
  mk('n7000000000002', '中段', 0);
  mk('n7000000000003', '终点', 500);
  console.log('seeded ' + root);
}

async function main() {
  if (process.argv[2] === 'seed') { seed(process.argv[3] || VAULT || ''); return; }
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
    return r.result?.result?.value;
  };
  const waitFor = async (fn, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(150); } return false; };

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl-track .tl__n').length`)) >= 3);

  /* ── ★1 建一条区间循环 ── */
  await ev(`document.getElementById('lk-loop-new')?.click(); true`);
  await waitFor(async () => (await ev(`!!document.getElementById('lp-ok')`)) === true);
  await ev(`(() => {
    const sel = document.getElementById('lp-start');
    const sel2 = document.getElementById('lp-end');
    if (!sel || !sel2) return false;
    sel.value = sel.options[0]?.value ?? '';
    sel2.value = sel2.options[sel2.options.length - 1]?.value ?? '';
    document.getElementById('lp-name').value = '轮回';
    document.getElementById('lp-ok').click();
    return true;
  })()`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl__loop').length`)) >= 1);
  await sleep(300);
  const loop1 = await ev(`(() => ({
    bands: document.querySelectorAll('.tl__loop').length,
    badge: document.querySelector('.tl__loop-badge')?.textContent ?? '',
    ghosts: document.querySelectorAll('.tl__ghost').length,
  }))()`);
  check('★1 区间循环：轴上出现循环带、徽标 2×、重复帧有幽灵节点', loop1.bands === 1 && loop1.badge === '2×' && loop1.ghosts >= 1, loop1);

  /* ── ★2 含自身 ⇒ 无限循环：闭环虚线 + ∞ ── */
  await ev(`document.querySelector('.tl__loop')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`);
  await waitFor(async () => (await ev(`!!document.getElementById('lp-self')`)) === true);
  await ev(`(() => {
    const c = document.getElementById('lp-self');
    c.checked = true;
    c.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(600);
  const loop2 = await ev(`(() => ({
    badge: document.querySelector('.tl__loop-badge')?.textContent ?? '',
    selfArc: !!document.querySelector('.tl-loop-self path'),
    marker: (() => { const p = document.querySelector('.tl-loop-self path'); return p ? p.getAttribute('marker-end') : null; })(),
    ghosts: document.querySelectorAll('.tl__ghost').length,
  }))()`);
  check('★2 勾「含自身」⇒ 徽标「含自身 ⇒ ∞」+ 闭环虚线带箭头（帧数收在 3 帧内）',
    String(loop2.badge).includes('∞') && loop2.selfArc === true && String(loop2.marker).includes('url(') && loop2.ghosts >= 1,
    loop2);

  /* ── ★3 含分支 → 子泳道在区间里也有"随主线重置"的带 ── */
  await ev(`(() => {
    const c = document.getElementById('lp-branch');
    if (!c) return false;
    c.checked = true;
    c.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  /* 先分叉出一条子线，再打开并列把子线加进来 */
  await ev(`document.getElementById('lk-tl-more')?.click(); true`);
  await sleep(200);
  await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().includes('从这条线分叉')); b?.click(); return true; })()`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]').length`)) >= 2);
  await sleep(400);
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-lane').length`)) >= 1);
  await ev(`document.getElementById('par-add')?.click(); true`);
  await sleep(250);
  await ev(`(() => { const b = [...document.querySelectorAll('.lk-lane-menu__item')].find((x) => x.textContent.includes('分支')); b?.click(); return true; })()`);
  await sleep(700);
  const par = await ev(`(() => ({
    lanes: document.querySelectorAll('.lk-lane').length,
    bands: document.querySelectorAll('.lk-lane__loop').length,
    bandWidth: Math.round(parseFloat(document.querySelector('.lk-lane__loop')?.style.width || '0')),
  }))()`);
  check('★3 含分支：并列里子泳道区间内出现"随主线重置"的淡色带',
    par.lanes >= 2 && par.bands >= 1 && par.bandWidth > 4, par);

  const errs = await ev(`window.__errs ?? []`);
  check('★4 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
