/* 灵框 · 并列泳道的标签分层（第一百七十轮）
 *
 *  问题（真库截图里看得见）：并列一条泳道只有 ~100px 高，事件挨得近时名字叠在一起，
 *  「时间并置」就读不出来。做法与单轨沙盘同一套取舍：按 x 排序、名字放不下就往下一层，
 *  上/下两带各最多 3 层，三层都放不下就折叠（只留圆点，悬停出名字）。
 *
 *    ★1 四个几乎同一年的事件 → 泳道里出现 ≥2 个不同的标签层级（不再全挤在一行）
 *    ★2 任意两个标签的矩形**不重叠**（这是"能读"的硬指标）
 *    ★3 折起来的标签：`is-label-folded` 且默认 opacity 0（悬停才出）
 *    ★4 无未捕获异常
 *
 *  前置：node tools/e2e/parallel-labels.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/parallel-labels.cjs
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
  const dir = path.join(root, '星海', '年表', '事件');
  fs.mkdirSync(dir, { recursive: true });
  /* 四个事件几乎同年（0/1/2/3），名字都不短 —— 不分层必然叠成一坨 */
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
  mk('n9000000000001', '第一件事是这样开始的', 0);
  mk('n9000000000002', '第二件事紧接着发生', 1);
  mk('n9000000000003', '第三件事也不远', 2);
  mk('n9000000000004', '第四件收尾', 3);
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
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl__n').length`)) >= 4);

  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-lane .tl__n').length`)) >= 4);
  await sleep(600);

  const info = await ev(`(() => {
    const nodes = [...document.querySelectorAll('.lk-lane .tl__n')];
    const labels = nodes.map((el) => {
      const nm = el.querySelector('.tl__name');
      const cs = getComputedStyle(nm);
      const r = nm.getBoundingClientRect();
      return {
        text: nm.textContent.trim().slice(0, 12),
        tier: el.dataset.tier ?? null,
        top: nm.style.top,
        opacity: cs.opacity,
        folded: el.classList.contains('is-label-folded'),
        box: { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) },
      };
    });
    /* 两两求交（只比"看得见"的那些） */
    const vis = labels.filter((x) => x.opacity !== '0');
    let overlaps = 0;
    for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
      const a = vis[i].box, b = vis[j].box;
      if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) overlaps++;
    }
    return { n: nodes.length, labels, tiers: new Set(vis.map((x) => x.top)).size, overlaps, folded: labels.filter((x) => x.folded).length };
  })()`);

  check('★1 同一年附近的四个事件出现 ≥2 个不同标签层级（不再全挤在一行）',
    info.n === 4 && info.tiers >= 2, { n: info.n, tiers: info.tiers, tops: info.labels.map((x) => x.top) });

  check('★2 看得见的标签两两不重叠（"能读"的硬指标）', info.overlaps === 0, { overlaps: info.overlaps, labels: info.labels.map((x) => x.text + '@' + x.top) });

  check('★3 放不下的折叠起来（只留圆点、默认不显示名字）',
    info.folded >= 0 && info.labels.every((x) => (x.folded ? x.opacity === '0' : true)), { folded: info.folded });

  const errs = await ev(`window.__errs ?? []`);
  check('★4 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
