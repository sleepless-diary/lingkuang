/* 灵框 · 并列视图（时间并置，第一百六十四轮）
 *
 *  用户 2026-11-29：「时间线最重要的功能就是时间并置」「上下并列，多世界的事件区分起来比较方便」。
 *  这一发的验收点：
 *    ★1 点「并列」→ 两条时间线各占一条泳道（左列有名字/世界，右侧有刻度）
 *    ★2 每泳道刻度**标签间距 ≥ 160px**（密度降一档；单轨沙盘是 ~72px）
 *    ★3 共用一套视图：缩放一次，**两条泳道的刻度一起变**
 *    ★4 节点各自出现在自己的泳道上（不串道）
 *    ★5 关掉「并列」→ 回到单轨沙盘（.tl-wrap 又可见）
 *    ★6 无未捕获异常
 *
 *  前置：node tools/e2e/parallel-lanes.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/parallel-lanes.cjs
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
  const ws = path.join(root, '星海');
  const mk = (tl, id, title, year) => {
    const dir = path.join(ws, tl, '事件');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${title}.md`), `---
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
  };
  mk('文明年表', 'n4000000000001', '第一批殖民舰出发', -3000);
  mk('文明年表', 'n4000000000002', '母星信号抵达', 1200);
  mk('殖民地史', 'n4000000000003', '殖民地建立', 40);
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
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl__n').length`)) >= 1);

  const snap = () => ev(`(() => {
    const lanes = [...document.querySelectorAll('.lk-lane')];
    return {
      on: document.getElementById('lk-parallel')?.classList.contains('is-active') ?? null,
      laneCount: lanes.length,
      names: lanes.map((l) => l.querySelector('.lk-lane__name')?.textContent ?? ''),
      metas: lanes.map((l) => l.querySelector('.lk-lane__meta')?.textContent ?? ''),
      laneNodes: lanes.map((l) => [...l.querySelectorAll('.lk-lane__track .tl__n')].map((n) => n.querySelector('.tl__name')?.textContent ?? '')),
      tickXs: lanes.map((l) => [...l.querySelectorAll('.lk-tick')].map((t) => parseFloat(t.style.left || '0')).sort((a, b) => a - b)),
      wrapVisible: (() => { const el = document.querySelector('.tl-wrap'); return el ? getComputedStyle(el).display !== 'none' : null; })(),
    };
  })()`);

  /* ★1 打开并列 */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await waitFor(async () => (await snap()).laneCount >= 2);
  const s1 = await snap();
  check('★1 两条时间线各占一条泳道（左列名字 + 世界/历法）',
    s1.on === true && s1.laneCount === 2 && s1.names.some((n) => n.includes('文明年表')) && s1.names.some((n) => n.includes('殖民地史')),
    { on: s1.on, laneCount: s1.laneCount, names: s1.names, metas: s1.metas });

  /* ★2 标签间距 ≥ 160px（每条泳道自己的刻度） */
  const gaps = s1.tickXs.map((arr) => (arr.length >= 2 ? Math.min(...arr.slice(1).map((x, i) => Math.round(x - arr[i]))) : null));
  check('★2 每泳道刻度标签间距 ≥ 160px（密度降一档）',
    gaps.every((g) => typeof g === 'number' && g >= 160), { gaps });

  /* ★4 节点不串道 */
  const lane0 = s1.laneNodes[0] ?? [];
  const lane1 = s1.laneNodes[1] ?? [];
  check('★3 节点各在自己的泳道上（不串道）',
    lane0.length + lane1.length === 3 && lane0.every((n) => !n.includes('殖民地建立')) && lane1.every((n) => !n.includes('殖民舰')),
    { lane0, lane1 });

  /* ★3 共用视图：滚轮缩放一次，两条泳道的刻度一起变 */
  const before = (await snap()).tickXs.map((a) => a.length);
  await ev(`(() => {
    const body = document.querySelector('.lk-lane__body');
    const r = body.getBoundingClientRect();
    body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -260, clientX: r.left + r.width / 2, clientY: r.top + 40 }));
    return true;
  })()`);
  await sleep(400);
  const s2 = await snap();
  const after = s2.tickXs.map((a) => a.length);
  check('★4 缩放一次两条泳道的刻度一起变（共用一套视图）',
    before.length === 2 && after.length === 2 && (after[0] !== before[0] || after[1] !== before[1]),
    { before, after });

  /* ★5 关掉并列 → 回单轨 */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await sleep(300);
  const s3 = await snap();
  check('★5 关掉「并列」→ 单轨沙盘回来（.tl-wrap 可见）',
    s3.on === false && s3.wrapVisible === true, { on: s3.on, wrapVisible: s3.wrapVisible });

  const errs = await ev(`window.__errs ?? []`);
  check('★6 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
