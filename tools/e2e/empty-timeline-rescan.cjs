/* 灵框 · **空时间线在回扫后不许消失**守卫（第一百六十轮，2026-11-28）
 *
 *  用户实测「标尺消失了，时间轴也没了，但是还能创建节点」= 一个世界里"有时间线目录、但一条 .md 都没有"
 *  的那一刻。扫描原来把这种目录当"没看见"跳过 ⇒ 整份替换 worldsets ⇒ 页签、标尺、轴线全没，
 *  而"新建节点"照样能用（它走 store 里还在的世界）。
 *
 *  做法（最短路径）：把时间线里**最后一个节点文件删掉**（等于用户在 Obsidian 里删的最后一条），
 *  让 vault watcher 回扫一次，然后检查：世界还在、页签还在、标尺还在 —— 目录还在就是这条时间线还在。
 *
 *  起实例（空 vault 也行，脚本自己种）：
 *    node tools/e2e/empty-timeline-rescan.cjs seed <vaultDir>     # 只种夹具
 *    LINGKUANG_VAULT=<vaultDir> LK_CDP_PORT=9363 node tools/e2e/empty-timeline-rescan.cjs
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9363';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

function seed(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const dir = path.join(root, '第七世界', '长河', '事件');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '唯一的一件事.md'), `---
id: n1000000000011
title: 唯一的一件事
year: 1900
precision: year
type: world_event
---
#描述：
只剩这一条

#正文：
删了它，这条时间线就空了

`, 'utf8');
  console.log('seeded ' + root);
}

async function main() {
  if (process.argv[2] === 'seed') { seed(process.argv[3] || (VAULT ? VAULT : '')); return; }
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
  const snap = () => ev(`(() => ({
    worlds: [...document.querySelectorAll('#lk-world-tabs .lk-world-tab[data-world]')].map((b) => b.textContent.trim()),
    tabs: [...document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]')].map((b) => b.textContent.trim()),
    ticks: document.querySelectorAll('.tl-scale .tl__axis-tick').length,
    nodes: document.querySelectorAll('.tl__n').length,
    emptyTitle: document.querySelector('.tl-empty__title')?.textContent ?? null,
  }))()`);

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  const boot = await waitFor(async () => (await snap()).nodes === 1) ? await snap() : await snap();
  check('★1 启动：世界在、页签「长河」在、标尺在、轴上一个节点', boot.worlds.includes('第七世界') && boot.tabs.some((t) => t.startsWith('长河')) && boot.ticks > 0 && boot.nodes === 1, boot);

  /* 删掉最后一个节点文件（= 用户在 Obsidian 里删掉最后一条），等回扫 */
  const f = path.join(VAULT, '第七世界', '长河', '事件', '唯一的一件事.md');
  check('★2 夹具文件存在（准备删它）', fs.existsSync(f), { f });
  fs.rmSync(f, { force: true });
  /* 让 watcher 一定能看见这一下：改一下同目录以外的 mtime（有些文件系统删除事件会合并） */
  const touched = path.join(VAULT, '第七世界');
  try { fs.utimesSync(touched, new Date(), new Date()); } catch { /* 无所谓 */ }

  const gone = await waitFor(async () => (await snap()).nodes === 0, 12000);
  const after = await snap();
  check('★3 回扫后轴上是空的（节点真的没了）', gone && after.nodes === 0, after);
  check('★4 世界没消失（不是整份替换把世界也带走了）', after.worlds.includes('第七世界'), after.worlds);
  check('★5 页签「长河」还在（目录还在 = 时间线还在）', after.tabs.some((t) => t.startsWith('长河')), after.tabs);
  check('★6 标尺还在（没有因为"0 节点"整块清空）', after.ticks > 0, { ticks: after.ticks });
  check('★7 画布上不是"这个世界还没有时间线"', after.emptyTitle !== '这个世界还没有时间线', { emptyTitle: after.emptyTitle });

  const errs = await ev(`window.__errs ?? []`);
  check('★8 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
