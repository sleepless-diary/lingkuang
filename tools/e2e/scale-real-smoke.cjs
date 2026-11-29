/* 灵框 · 真实数据冒烟（第一百六十九轮）：**不假设**库里有什么，只验"打开→看→并列→回来"不炸
 *
 *  为什么要一条不假设数据的：其它守卫都自带夹具（几个节点、几条线），真库是"112 条设定 +
 *  27 个事件 + 6 条时间线"这种规模，夹具永远测不到。这条拿**真库的副本**跑，只验四件事：
 *    ★1 打开就有一个世界、至少一条有时间线的事件轴
 *    ★2 切到并列：每条有节点的时间线各占一条泳道，刻度都画出来了
 *    ★3 并列里滚轮缩放 / 拖动不炸（共用视图）
 *    ★4 关掉并列回单轨、再切一次并列 —— 全程无未捕获异常
 *
 *  用法（先把真库拷一份，别拿原库跑）：
 *    LINGKUANG_VAULT=<副本> LK_CDP_PORT=9362 node tools/e2e/scale-real-smoke.cjs
 */
const PORT = process.env.LK_CDP_PORT || '9362';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

async function main() {
  const VAULT = process.env.LINGKUANG_VAULT;
  if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT（真库副本）'); process.exit(1); }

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
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl__n').length`)) >= 1);

  const boot = await ev(`(() => ({
    worlds: [...document.querySelectorAll('#lk-world-tabs .lk-world-tab[data-world]')].map((b) => b.textContent.trim()),
    tabs: [...document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]')].map((b) => b.textContent.trim()),
    nodes: document.querySelectorAll('.tl-track .tl__n').length,
    ticks: document.querySelectorAll('.tl-scale .tl__axis-tick').length,
  }))()`);
  check('★1 打开就有世界、有时间线页签、轴上有事件',
    (boot.worlds ?? []).length >= 1 && (boot.tabs ?? []).length >= 1 && boot.nodes >= 1 && boot.ticks > 0, boot);

  /* ★2 切并列 */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-lane').length`)) >= 1);
  await sleep(600);
  const par = await ev(`(() => ({
    lanes: [...document.querySelectorAll('.lk-lane')].map((l) => ({
      name: l.querySelector('.lk-lane__name')?.textContent ?? '',
      nodes: l.querySelectorAll('.tl__n').length,
      ticks: l.querySelectorAll('.lk-tick').length,
    })),
  }))()`);
  check('★2 并列：每条时间线一条泳道，刻度都画出来了、节点各在自家泳道',
    (par.lanes ?? []).length >= 1 && par.lanes.every((l) => l.ticks > 0)
      && par.lanes.reduce((a, l) => a + l.nodes, 0) >= 1, par);

  /* ★3 共用视图：缩放 + 拖动不炸 */
  const before = await ev(`[...document.querySelectorAll('.lk-tick')].map((t) => t.style.left).join('|')`);
  await ev(`(() => {
    const body = document.querySelector('.lk-lane__body');
    const r = body.getBoundingClientRect();
    body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -220, clientX: r.left + r.width / 2, clientY: r.top + 40 }));
    return true;
  })()`);
  await sleep(400);
  await ev(`(() => {
    const body = document.querySelector('.lk-lane__body');
    const r = body.getBoundingClientRect();
    body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 600, clientY: r.top + 40, pointerId: 1, buttons: 1 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 500, clientY: r.top + 40, pointerId: 1, buttons: 1 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 500, clientY: r.top + 40, pointerId: 1, buttons: 0 }));
    return true;
  })()`);
  await sleep(300);
  const after = await ev(`[...document.querySelectorAll('.lk-tick')].map((t) => t.style.left).join('|')`);
  check('★3 并列里缩放/拖动生效（刻度位置变了）', before !== after && !!after, { changed: before !== after });

  /* ★4 关掉、再开一次，全程无异常 */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await sleep(400);
  const backSingle = await ev(`document.querySelector('.tl-wrap') ? getComputedStyle(document.querySelector('.tl-wrap')).display !== 'none' : false`);
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await sleep(500);
  const again = await ev(`document.querySelectorAll('.lk-lane').length`);
  const errs = await ev(`window.__errs ?? []`);
  check('★4 关掉并列回单轨、再开一次照常；全程无未捕获异常',
    backSingle === true && again >= 1 && Array.isArray(errs) && errs.length === 0, { backSingle, again, errs });

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
