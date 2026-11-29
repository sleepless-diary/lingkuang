/* 灵框 · 超长时间尺度（P0 第一步）：**年份要读得出来**（第一百六十二轮）
 *
 *  `|y| ≥ 1 万` 时读成「300 万 / 1.2 亿」（节点标签、标尺刻度、指针日期三处）。
 *  只改显示：节点里存的 `year` 仍是绝对年整数，排序/坐标/落盘不受影响。
 *  为什么先做这一条：百万年跨度下 `3000000年` 一屏挤不下几个刻度，而且肉眼比不出大小。
 *
 *  前置：node tools/e2e/seed-big-year.cjs <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/scale-big-year.cjs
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
  const dir = path.join(root, '星海', '文明年表', '事件');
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
  mk('n2000000000001', '第一批殖民舰出发', 3000000);
  mk('n2000000000002', '母星信号抵达', 3120000);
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
  const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  const ok = await waitFor(async () => (await ev(`document.querySelectorAll('.tl__n').length`)) === 2);
  const snap = await ev(`(() => ({
    nodes: [...document.querySelectorAll('.tl__n')].map((el) => ({
      name: el.querySelector('.tl__name')?.textContent ?? '',
      year: el.querySelector('.tl__year')?.textContent ?? '',
      left: el.style.left,
    })),
    ticks: [...document.querySelectorAll('.tl-scale .tl__axis-label')].map((x) => x.textContent),
    cursor: document.querySelector('.tl-cursor-time')?.textContent ?? '',
    rulerTicks: document.querySelectorAll('.tl-scale .tl__axis-tick').length,
  }))()`);

  check('★1 两个节点都在轴上（百万年跨度能 fit 出来）', ok === true && (snap.nodes ?? []).length === 2, snap.nodes);
  check('★2 节点年份读成「万」而不是裸数字（300万 / 312万）',
    (snap.nodes ?? []).every((n) => /万/.test(n.year)) && (snap.nodes ?? []).some((n) => n.year.includes('300万')),
    (snap.nodes ?? []).map((n) => n.year));
  check('★3 标尺刻度也读成「万」（不是 3000000 这种一屏放不下的大数）',
    (snap.ticks ?? []).length > 0 && (snap.ticks ?? []).some((t) => /万/.test(t)) && !(snap.ticks ?? []).some((t) => /^\d{7,}年$/.test(t)),
    snap.ticks);
  check('★4 标尺没被压没（刻度还在）', (snap.rulerTicks ?? 0) > 0, { ticks: snap.rulerTicks });

  const errs = await ev(`window.__errs ?? []`);
  check('★5 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
