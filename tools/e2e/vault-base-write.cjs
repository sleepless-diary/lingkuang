/* 灵框 · **写盘认读法**守卫（第一百六十轮，2026-11-28）
 *
 *  用户实测「标尺消失了，时间轴也没了，但是还能创建节点」→ 顺着这条查出来两件事：
 *    ① 库的读法设了 `worldsBase` 之后，`nodePath()` 还往 vault 顶层写 —— 节点写到了扫不到的地方；
 *    ② 时间线目录里一个 `.md` 都没有时（删掉最后一个节点后就是），扫描直接跳过该目录
 *       ⇒ 整份替换后页签/标尺/轴线一起消失，而"新建节点"照样能用。
 *
 *  这里守 ①：在 UI 里建一个节点，它必须落在 `设定/第一世界/主线/事件/` 下，
 *  vault 顶层不能长出 `第一世界/`；回扫之后它还必须**还在轴上**。
 *
 *  前置：node tools/e2e/seed-base-write.cjs <vaultDir>
 *  起实例：LINGKUANG_VAULT=<vaultDir> LINGKUANG_TEST_DATA=<tmp>/wb.json … --remote-debugging-port=9362
 *  跑：LINGKUANG_VAULT=<vaultDir> LK_CDP_PORT=9362 node tools/e2e/vault-base-write.cjs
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
  const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  /* ── 启动：世界 = 设定/ 下的目录，沙盘上有标尺 ── */
  const worlds = await waitFor(async () => (await ev(`document.querySelectorAll('#lk-world-tabs .lk-world-tab[data-world]').length`)) >= 1)
    ? await ev(`[...document.querySelectorAll('#lk-world-tabs .lk-world-tab[data-world]')].map((b) => b.textContent.trim())`)
    : [];
  check('★1 世界栏是读法下的世界（第一世界 / 第二世界）', worlds.includes('第一世界') && worlds.includes('第二世界'), worlds);

  const before = await ev(`(() => ({ ticks: document.querySelectorAll('.tl-scale .tl__axis-tick').length, nodes: document.querySelectorAll('.tl__n').length }))()`);
  check('★2 有标尺、轴上有那一个节点', before.ticks > 0 && before.nodes === 1, before);

  /* ── 在 UI 里建一个节点 ── */
  const opened = await ev(`(() => {
    const b = document.getElementById('lk-node-new');
    if (!b) return false;
    b.click(); return true;
  })()`);
  const hasForm = await waitFor(async () => (await ev(`!!document.getElementById('nf-title')`)) === true);
  check('★3 点「＋节点」打开了新建表单', opened === true && hasForm, null);

  await ev(`(() => {
    const t = document.getElementById('nf-title');
    t.value = '写盘路径守卫';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('nf-ok')?.click();
    return true;
  })()`);

  const target1 = path.join(VAULT, '设定', '第一世界', '主线', '事件', '写盘路径守卫.md');
  const wroteRight = await waitFor(() => fs.existsSync(target1), 12000);
  check('★4 节点写到 `设定/第一世界/主线/事件/`（按读法落盘）', wroteRight, { target: target1, exists: fs.existsSync(target1) });

  const wrongDir = path.join(VAULT, '第一世界');
  check('★5 vault 顶层没有长出 `第一世界/`（旧 bug 的现场）', !fs.existsSync(wrongDir), { wrong: wrongDir, exists: fs.existsSync(wrongDir) });

  /* ── 回扫之后节点还在轴上（写盘位置必须是扫描读得到的那个） ── */
  await sleep(2600);
  const after = await ev(`(() => ({
    ticks: document.querySelectorAll('.tl-scale .tl__axis-tick').length,
    nodes: document.querySelectorAll('.tl__n').length,
    names: [...document.querySelectorAll('.tl__n .tl__name')].map((x) => x.textContent.trim()),
    tabs: [...document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]')].map((b) => b.textContent.trim()),
  }))()`);
  check('★6 回扫之后节点仍在轴上（没被一次重扫冲掉）', after.nodes === 2 && after.names.some((n) => n.includes('写盘路径守卫')), after);
  check('★7 标尺还在（页签 + 刻度都没丢）', after.ticks > 0 && after.tabs.some((t) => t.startsWith('主线')), after.tabs);

  const errs = await ev(`window.__errs ?? []`);
  check('★8 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
