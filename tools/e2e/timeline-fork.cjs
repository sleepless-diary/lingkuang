/* 灵框 · 时间线分叉（第一百六十六轮 · P3 第一步）
 *
 *  用户 2026-11-29 定的模型：**未改写的历史继承；被改写的那段退化成快照；过去的不要动**。
 *  这一发只落"继承"这一半（改继承节点 → 复制成自己的，是下一发的 COW）：
 *
 *    ★1 时间线「⋯」→「从这条线分叉…」→ 多出一条子线并切过去
 *    ★2 子线显示父线的历史（暗色只读层），自己一条节点都没有；**不显示"还没有内容"的卡片**
 *    ★3 父线的 .md 一个字节没动、也没多出文件（继承是引用，不是复制）
 *    ★4 回扫之后 fork 还在（fork 只存在 JSON 里，丢了子线就变成"独立线"、父线历史当场消失）
 *    ★5 无未捕获异常
 *
 *  前置：node tools/e2e/timeline-fork.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/timeline-fork.cjs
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
  mk('n6000000000001', '旧事', -100);
  mk('n6000000000002', '新事', 200);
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

  const PARENT_FILE = path.join(VAULT, '星海', '主线', '事件', '旧事.md');
  const before = fs.readFileSync(PARENT_FILE, 'utf8');
  const parentFilesBefore = fs.readdirSync(path.join(VAULT, '星海', '主线', '事件')).sort();

  /* ── ★1 从这条线分叉 ── */
  await ev(`document.getElementById('lk-tl-more')?.click(); true`);
  await sleep(250);
  const menuItems = await ev(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => t.includes('分叉'))`);
  const clicked = await ev(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().includes('从这条线分叉'));
    b?.click(); return !!b;
  })()`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]').length`)) >= 2);
  await sleep(500);
  const tabs = await ev(`[...document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]')].map((b) => b.textContent.trim())`);
  const active = await ev(`document.querySelector('.lk-tl-tabs .lk-tl-tab.is-active')?.textContent.trim() ?? ''`);
  check('★1 「从这条线分叉…」新建子线并切过去', clicked === true && tabs.length === 2 && String(active).includes('分支'),
    { menuItems, tabs, active });

  /* ── ★2 子线显示父线历史（暗色只读层），自己没有节点、也不显示空卡片 ── */
  const shape = await ev(`(() => ({
    inherited: document.querySelectorAll('#lk-inherited .tl__n').length,
    own: document.querySelectorAll('.tl-track .tl__n').length,
    emptyCard: !!document.querySelector('.tl-empty'),
    forkFlag: !!document.querySelector('.tl-fork-flag'),
    inheritedNames: [...document.querySelectorAll('#lk-inherited .tl__name')].map((x) => x.textContent.trim()),
    pointerEvents: (() => { const el = document.querySelector('#lk-inherited .tl__n'); return el ? getComputedStyle(el).pointerEvents : null; })(),
  }))()`);
  check('★2 子线显示父线的历史（只读、虚线圆点），自己没有节点、也不弹"还没有内容"卡片',
    shape.inherited === 2 && shape.own === 0 && shape.emptyCard === false && shape.pointerEvents === 'auto'
      && shape.inheritedNames.some((n) => n.includes('旧事')) && shape.inheritedNames.some((n) => n.includes('新事')),
    shape);

  /* ── ★3 父线文件一个字节没动、也没多出文件 ── */
  const after = fs.readFileSync(PARENT_FILE, 'utf8');
  const parentFilesAfter = fs.readdirSync(path.join(VAULT, '星海', '主线', '事件')).sort();
  check('★3 父线 .md 逐字节不变，也没多出/少掉文件（继承是引用，不是复制）',
    after === before && JSON.stringify(parentFilesAfter) === JSON.stringify(parentFilesBefore),
    { sameBytes: after === before, before: parentFilesBefore, after: parentFilesAfter });

  /* ── ★4 fork 写进 JSON；外部改父线事件触发回扫后，fork 与继承都还在 ── */
  const savedFork = await waitFor(() => {
    try {
      const j = JSON.parse(fs.readFileSync(DATA, 'utf8'));
      const tls = j.worldsets?.['星海']?.timelines ?? {};
      return Object.values(tls).some((t) => t.fork && t.fork.tlName === '主线');
    } catch { return false; }
  }, 8000);
  check('★4a fork 写进了世界数据（只进 JSON）', savedFork, null);

  fs.appendFileSync(PARENT_FILE, '\n<!-- rescan probe -->\n', 'utf8');
  await sleep(2500);
  const afterScan = await ev(`(() => ({
    inherited: document.querySelectorAll('#lk-inherited .tl__n').length,
    active: document.querySelector('.lk-tl-tabs .lk-tl-tab.is-active')?.textContent.trim() ?? '',
  }))()`);
  check('★4b 回扫之后继承还在（fork 没被整份替换丢掉）',
    afterScan.inherited === 2 && String(afterScan.active).includes('分支'), afterScan);

  /* ── ★6 从**某个事件**分叉（不是从起点）：继承只到那个事件为止 + 分叉小旗 ── */
  /* 先切回父线（★4b 之后停在子线，子线上没有"自己的节点"可右键） */
  await ev(`document.querySelector('.lk-tl-tabs .lk-tl-tab[data-tl]')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl-wrap .tl__n').length`)) >= 2);
  await sleep(400);

  await ev(`(() => {
    const el = document.querySelector('.tl-wrap .tl__n[data-id="n6000000000001"]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    return true;
  })()`);
  await sleep(250);
  const opened = await ev(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '从这里分叉…')`);
  await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '从这里分叉…'); b?.click(); return true; })()`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-tl-tabs .lk-tl-tab[data-tl]').length`)) >= 3);
  await sleep(600);
  const at = await ev(`(() => ({
    inherited: [...document.querySelectorAll('#lk-inherited .tl__name')].map((x) => x.textContent.trim()),
    flag: !!document.querySelector('.tl-fork-flag'),
    active: document.querySelector('.lk-tl-tabs .lk-tl-tab.is-active')?.textContent.trim() ?? '',
  }))()`);
  check('★6 从某个事件分叉：只继承到那个事件（旧事），并画出分叉小旗',
    opened === true && at.inherited.length === 1 && at.inherited[0].includes('旧事') && at.flag === true && String(at.active).includes('分支'),
    { opened, at });

  /* ── ★7 COW：把继承来的节点"改为本线版本" —— 复制成子线自己的一份，父线不动 ── */
  const parentBytes = fs.readFileSync(PARENT_FILE, 'utf8');
  const childFile = path.join(VAULT, '星海', '主线·分支2', '事件', '旧事.md');
  await ev(`document.querySelector('#lk-inherited .tl__n[data-parent-id="n6000000000001"]')?.click(); true`);
  await sleep(250);
  const menuText = await ev(`[...document.querySelectorAll('.lk-lane-menu__item')].map((b) => b.textContent.trim())`);
  await ev(`(() => { const b = [...document.querySelectorAll('.lk-lane-menu__item')].find((x) => x.textContent.includes('改为本线版本')); b?.click(); return true; })()`);
  await sleep(800);
  const cow = await ev(`(() => ({
    own: document.querySelectorAll('.tl-track .tl__n').length,
    inherited: document.querySelectorAll('#lk-inherited .tl__n').length,
    ownId: document.querySelector('.tl-track .tl__n')?.dataset.id ?? '',
  }))()`);
  const wroteCopy = await waitFor(() => fs.existsSync(childFile), 8000);
  const copyMd = wroteCopy ? fs.readFileSync(childFile, 'utf8') : '';
  check('★7 COW：继承节点「改为本线版本」→ 子线多出自己的一份（新 id），继承层让位',
    Array.isArray(menuText) && menuText.some((t) => String(t).includes('改为本线版本'))
      && cow.own === 1 && cow.inherited === 0 && cow.ownId && cow.ownId !== 'n6000000000001',
    { menuText, cow });
  check('★7b 副本的 .md 落在**子线**目录、带 origin 指回原件，父线文件依旧逐字节不变',
    wroteCopy && /^origin:\s*n6000000000001/m.test(copyMd) && fs.readFileSync(PARENT_FILE, 'utf8') === parentBytes,
    { wroteCopy, hasOrigin: /^origin:\s*n6000000000001/m.test(copyMd) });

  /* ── ★8 回扫之后：origin 要 survive（靠 md 里的 origin 认亲，否则继承版会重新冒出来） ── */
  if (wroteCopy) {
    fs.appendFileSync(childFile, '\n<!-- rescan probe -->\n', 'utf8');
    await sleep(2500);
    const afterCowScan = await ev(`(() => ({
      own: document.querySelectorAll('.tl-track .tl__n').length,
      inherited: document.querySelectorAll('#lk-inherited .tl__n').length,
    }))()`);
    check('★8 回扫之后仍然"1 个自有 + 0 个继承"（origin 从 md 读回来了）',
      afterCowScan.own === 1 && afterCowScan.inherited === 0, afterCowScan);
  } else {
    check('★8 回扫之后仍然"1 个自有 + 0 个继承"（origin 从 md 读回来了）  [跳过：副本没写出来]', false, null);
  }

  /* ── ★9 回到过去：在分叉点**之前**写一个自己的事件 ⇒ 改写段 + 往左的回边 ── */
  const parentBeforeRewrite = fs.readFileSync(PARENT_FILE, 'utf8');
  await ev(`document.getElementById('lk-node-new')?.click(); true`);
  await waitFor(async () => (await ev(`!!document.getElementById('nf-title')`)) === true);
  await ev(`(() => {
    const t = document.getElementById('nf-title'); t.value = '回到过去'; t.dispatchEvent(new Event('input', { bubbles: true }));
    const tm = document.getElementById('nf-time'); tm.value = '-500'; tm.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await ev(`document.getElementById('nf-ok')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.tl-track .tl__n').length`)) >= 2, 8000);
  await sleep(600);
  const rewrite = await ev(`(() => ({
    band: !!document.querySelector('.tl-rewrite'),
    bandWidth: Math.round(parseFloat(document.querySelector('.tl-rewrite')?.style.width || '0')),
    /* ⚠️ 只挑直接子 path：defs 里那颗箭头 marker 也是个 <path>，选 '#lk-rewrite path' 会抓到它（没有 marker-end） */
    arc: !!document.querySelector('#lk-rewrite > path'),
    marker: (() => { const p = document.querySelector('#lk-rewrite > path'); return p ? p.getAttribute('marker-end') : null; })(),
    own: document.querySelectorAll('.tl-track .tl__n').length,
  }))()`);
  check('★9 改写段 + 回边：分叉点之前的事件被画成色带，并有一条从分叉点往左的虚线箭头',
    rewrite.own === 2 && rewrite.band === true && rewrite.bandWidth > 4 && rewrite.arc === true && String(rewrite.marker).includes('url('),
    rewrite);
  check('★9b 回到过去只动子线：父线 .md 依旧逐字节不变', fs.readFileSync(PARENT_FILE, 'utf8') === parentBeforeRewrite, null);

  const errs = await ev(`window.__errs ?? []`);
  check('★5 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
