/* 灵框 · 跨世界因果线（第一百六十五轮 · P2）
 *
 *  用户 2026-11-29：「事件的传播…把借用当前的因果线，事件发生是因，连接到另一事件是果，
 *  这个因果线做成可以跨世界的，单世界模式下就是时间轴长出了一条渐隐的侧枝」。
 *
 *  验收：
 *    ★1 并列模式：跨泳道的因果画成一条曲线（一条，不多不少），起止点各自落在两个节点上
 *    ★2 那条线上带说明（→ 世界 · 时间线 · 事件），hover 就知道它连到哪
 *    ★3 单世界模式：同一条因果变成「渐隐侧枝」（只有一小截，不画到目标）
 *    ★4 md 一个字没改（causes 仍是 id 数组；跨世界靠全库解析）
 *    ★5 无未捕获异常
 *
 *  前置：node tools/e2e/parallel-wires.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LK_CDP_PORT=9362 node tools/e2e/parallel-wires.cjs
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

const NODE_A = 'n5000000000001';
const NODE_B = 'n5000000000002';

function seed(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const mk = (ws, tl, id, title, year, causes) => {
    const dir = path.join(root, ws, tl, '事件');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${title}.md`), `---
id: ${id}
title: ${title}
year: ${year}
precision: year
type: world_event${causes ? `\ncauses: [${causes}]` : ''}
---
#描述：
${title}

#正文：
夹具

`, 'utf8');
  };
  mk('星海', '文明年表', NODE_A, '母星沦陷', 1200);
  mk('第二世界', '远征史', NODE_B, '收到沦陷消息', 1300);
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

  /* ── ★0 从界面上加一条**跨世界**因果：单轨 → 点事件 → 因果区「跨线选…」 ── */
  /* 用指针事件"点"节点（合成 click 不触发选中：时间线的选中走 pointerup 的空间判定，
     见 create-node-panel.cjs 里同一套做法） */
  await ev(`(() => {
    const el = document.querySelector('.tl-wrap .tl__n[data-id="n5000000000001"]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const opt = { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1, pointerType: 'mouse' };
    el.dispatchEvent(new PointerEvent('pointerdown', opt));
    window.dispatchEvent(new PointerEvent('pointerup', { ...opt, buttons: 0 }));
    return true;
  })()`);
  const detailOpen = await waitFor(async () => (await ev(`!!document.getElementById('d-causes-cross')`)) === true);
  await ev(`document.getElementById('d-causes-cross')?.click(); true`);
  await sleep(250);
  const pickItems = await ev(`[...document.querySelectorAll('.lk-lane-menu__item')].map((b) => b.textContent.trim())`);
  const picked = await ev(`(() => {
    const b = [...document.querySelectorAll('.lk-lane-menu__item')].find((x) => x.textContent.includes('收到沦陷消息'));
    b?.click(); return !!b;
  })()`);
  const mdFile = path.join(VAULT, '星海', '文明年表', '事件', '母星沦陷.md');
  const savedToMd = await waitFor(() => {
    try { return /^causes:\s*\[n5000000000002\]/m.test(fs.readFileSync(mdFile, 'utf8')); } catch { return false; }
  }, 8000);
  check('★0 「跨线选…」能挑到别的世界的事件，并写进 causes（md 仍是 id 数组）',
    detailOpen === true && Array.isArray(pickItems) && pickItems.some((t) => t.includes('第二世界')) && picked === true && savedToMd === true,
    { detailOpen, pickItems: (pickItems ?? []).slice(0, 3), picked, savedToMd });

  /* ── 打开并列，并把第二个世界加进来 ── */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-lane').length`)) >= 1);
  await ev(`document.getElementById('par-add')?.click(); true`);
  await sleep(250);
  await ev(`(() => {
    const b = [...document.querySelectorAll('.lk-lane-menu__item')].find((x) => x.textContent.includes('远征史'));
    b?.click();
    return true;
  })()`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-lane').length`)) >= 2);
  await sleep(400);

  /* ── ★1 一条跨泳道曲线，起止点落在两个节点上 ── */
  const geo = await ev(`(() => {
    const host = document.querySelector('#lk-parallel-host');
    const hr = host.getBoundingClientRect();
    const wires = [...document.querySelectorAll('.lk-wire')];
    const path = wires[0];
    const d = path?.getAttribute('d') ?? '';
    const nums = (d.match(/-?\\d+(\\.\\d+)?/g) ?? []).map(Number);
    const dot = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2 - hr.left), y: Math.round(r.top + r.height / 2 - hr.top + host.scrollTop) };
    };
    return {
      count: wires.length,
      d,
      start: nums.length >= 2 ? { x: Math.round(nums[0]), y: Math.round(nums[1]) } : null,
      end: nums.length >= 8 ? { x: Math.round(nums[nums.length - 2]), y: Math.round(nums[nums.length - 1]) } : null,
      /* ⚠️ 必须限定在 #lk-parallel 里：单轨沙盘（.tl-wrap）里同名节点也在 DOM 上，
         但它此刻 display:none ⇒ rect 全 0，取到它就会得出 -1109 这种荒谬坐标。 */
      src: dot('#lk-parallel-host .tl__n[data-id="${NODE_A}"]'),
      dst: dot('#lk-parallel .lk-lane:nth-child(3) .tl__n[data-id="${NODE_B}"]') ?? dot('#lk-parallel-host .tl__n[data-id="${NODE_B}"]'),
      title: path?.querySelector('title')?.textContent ?? '',
    };
  })()`);
  const near = (a, b, tol = 6) => !!a && !!b && Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
  check('★1 并列模式：一条跨泳道曲线，起止点各自落在两个节点上（不多画）',
    geo.count === 1 && near(geo.start, geo.src) && near(geo.end, geo.dst), geo);

  /* ── ★2 线上带说明 ── */
  check('★2 线上写着它连到哪（世界 · 时间线 · 事件）',
    String(geo.title).includes('远征史') && String(geo.title).includes('收到沦陷消息'), geo.title);

  /* ── ★3 关掉并列 → 单轨模式变渐隐侧枝 ── */
  await ev(`document.getElementById('lk-parallel')?.click(); true`);
  await sleep(500);
  const side = await ev(`(() => {
    const ps = [...document.querySelectorAll('#lk-side-causes path[data-side]')];
    return { count: ps.length, title: ps[0]?.querySelector('title')?.textContent ?? '', d: ps[0]?.getAttribute('d') ?? '' };
  })()`);
  check('★3 单世界模式：同一条因果变成一截渐隐侧枝（不画到目标）',
    side.count === 1 && String(side.title).includes('第二世界'), side);

  /* ── ★4 md 没被改写（causes 仍是 id 数组）── */
  const md = fs.readFileSync(path.join(VAULT, '星海', '文明年表', '事件', '母星沦陷.md'), 'utf8');
  check('★4 md 里仍然只有 id（没有写世界名/时间线名，跨世界靠全库解析）',
    /^causes:\s*\[n5000000000002\]/m.test(md), md.split('\n').slice(0, 8));

  /* ── ★6 创建节点面板也能挑跨世界因果（与节点面板同一套 node-pick）── */
  await ev(`document.getElementById('lk-node-new')?.click(); true`);
  const formOpen = await waitFor(async () => (await ev(`!!document.getElementById('nf-causes-cross')`)) === true);
  await ev(`(() => { const t = document.getElementById('nf-title'); t.value = '新事件跨线'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await ev(`document.getElementById('nf-causes-cross')?.click(); true`);
  await sleep(250);
  const crossChip = await ev(`(() => {
    const b = [...document.querySelectorAll('.lk-lane-menu__item')].find((x) => x.textContent.includes('收到沦陷消息'));
    b?.click(); return true;
  })()`);
  await sleep(200);
  const chipIsCross = await ev(`!!document.querySelector('#nf-causes .ed-cause.is-cross')`);
  await ev(`document.getElementById('nf-ok')?.click(); true`);
  const newFile = path.join(VAULT, '星海', '文明年表', '事件', '新事件跨线.md');
  const wroteCross = await waitFor(() => { try { return /^causes:\s*\[n5000000000002\]/m.test(fs.readFileSync(newFile, 'utf8')); } catch { return false; } }, 8000);
  check('★6 创建节点面板：跨线选… → chip 标记为跨线 → 建出来带着跨世界 causes',
    formOpen === true && crossChip === true && chipIsCross === true && wroteCross === true,
    { formOpen, crossChip, chipIsCross, wroteCross });

  const errs = await ev(`window.__errs ?? []`);
  check('★5 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
