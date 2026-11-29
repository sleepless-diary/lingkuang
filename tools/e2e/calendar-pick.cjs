/* 灵框 · 历法选择器（第一百七十一轮 · P1 第 1 条）
 *
 *  之前 `Timeline.calendar` 只能手改 JSON —— 用户要的是"不同星球各有一套时间/历法"，
 *  界面上必须有个入口。这一发加了「历法」面板（公历 / 360 / 364 / 412 天四套预设）。
 *
 *    ★1 点「历法」开面板，列出预设，当前那套高亮
 *    ★2 选「360 天制」→ 面板当前历法变了、世界数据里写上 calendar（id = cal-d360）
 *    ★3 换历法会**改事件落在轴上哪一刻**（历法就是"年 → 天"的换算）：节点 x 变了
 *    ★4 选回公历 → calendar 键被删掉（回到内置函数历法，不是留个空对象）
 *    ★5 无未捕获异常
 *
 *  前置：node tools/e2e/calendar-pick.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/calendar-pick.cjs
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const DATA = process.env.LINGKUANG_TEST_DATA;
const PORT = process.env.LK_CDP_PORT || '9362';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

function seed(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const dir = path.join(root, '星海', '年表', '事件');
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
  mk('n1100000000001', '早事', 0);
  mk('n1100000000002', '晚事', 100);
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
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl__n').length`)) >= 2);
  const xBefore = await ev(`[...document.querySelectorAll('.tl-track .tl__n')].map((n) => n.style.left).join('|')`);

  /* ★1 面板 */
  await ev(`document.getElementById('lk-cal-edit')?.click(); true`);
  const opened = await waitFor(async () => (await ev(`document.querySelectorAll('.lk-cal-row').length`)) >= 3);
  const presets = await ev(`(() => ({
    rows: [...document.querySelectorAll('.lk-cal-row b')].map((b) => b.textContent),
    on: document.querySelector('.lk-cal-row.is-on b')?.textContent ?? '',
  }))()`);
  check('★1 点「历法」开面板：列出预设、当前那套高亮（公历）',
    opened === true && presets.rows.length >= 3 && presets.rows.some((t) => t.includes('公历')) && String(presets.on).includes('公历'),
    presets);

  /* ★2 选 360 天制 */
  await ev(`(() => { const b = document.querySelector('.lk-cal-row[data-cal="d360"]'); b?.click(); return true; })()`);
  await sleep(600);
  const afterPick = await ev(`(() => ({
    on: document.querySelector('.lk-cal-row.is-on b')?.textContent ?? '',
    cur: [...document.querySelectorAll('.lk-era-panel__hint')].map((x) => x.textContent).find((t) => t.includes('当前')) ?? '',
    x: [...document.querySelectorAll('.tl-track .tl__n')].map((n) => n.style.left).join('|'),
  }))()`);
  const savedCal = await waitFor(() => {
    try {
      const j = JSON.parse(fs.readFileSync(DATA, 'utf8'));
      const tls = j.worldsets?.['星海']?.timelines ?? {};
      return Object.values(tls).some((t) => t.calendar && String(t.calendar.id) === 'cal-d360');
    } catch { return false; }
  }, 8000);
  check('★2 选「360 天制」→ 当前历法变了、写进世界数据',
    String(afterPick.on).includes('360') && String(afterPick.cur).includes('360') && savedCal === true, afterPick);

  /* ★3 换历法会改事件落在轴上的哪一刻（历法就是"年 → 天"的换算）
     ⚠️ 不能只看 left 字符串：fit 之后两个节点仍然贴在两端，位移被归一化掉了。
     要比**两点的像素间距**——它只由"这 100 年到底有多少天"决定（360 vs 365.25 ⇒ 差 ~1.4%）。 */
  const gapOf = (str) => {
    const xs = String(str).split('|').map((t) => parseFloat(t) || 0).sort((a, b) => a - b);
    return xs.length >= 2 ? Math.round(xs[xs.length - 1] - xs[0]) : 0;
  };
  await ev(`(() => {
    const wrap = document.querySelector('.tl-wrap');
    wrap.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(700);
  const xAfterFit = await ev(`[...document.querySelectorAll('.tl-track .tl__n')].map((n) => n.style.left).join('|')`);
  const gapBefore = gapOf(xBefore), gapAfter = gapOf(xAfterFit);
  check('★3 换历法后"两点间距"变了（100 年在 360 天制里更短 ⇒ 历法真的参与了换算）',
    gapBefore > 0 && gapAfter > 0 && Math.abs(gapAfter - gapBefore) >= 5,
    { gapBefore, gapAfter, xBefore, xAfterFit });

  /* ★4 选回公历 → calendar 键被删掉 */
  await ev(`(() => { const b = document.querySelector('.lk-cal-row[data-cal="gregorian"]'); b?.click(); return true; })()`);
  await sleep(1200);
  const backDefault = await waitFor(() => {
    try {
      const j = JSON.parse(fs.readFileSync(DATA, 'utf8'));
      const tls = j.worldsets?.['星海']?.timelines ?? {};
      return Object.values(tls).every((t) => !t.calendar);
    } catch { return false; }
  }, 8000);
  check('★4 选回公历 → calendar 字段被删掉（回到内置函数历法）', backDefault, null);

  const errs = await ev(`window.__errs ?? []`);
  check('★5 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
