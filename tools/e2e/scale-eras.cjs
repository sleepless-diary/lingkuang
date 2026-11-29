/* 灵框 · 纪元色带（第一百六十二轮 · P0「超长时间尺度」）
 *
 *  用户要的是：百万年 / 多纪元的世界观能一眼看出"这一段是第几纪元"。
 *  这一发的验收点：
 *    ★1 点「纪元」开面板、加两个纪元 → 轴上出现两段色带（名字对得上）
 *    ★2 色带跟着平移/缩放走（改 pan 后色块的 left 变了）
 *    ★3 纪元只进 JSON、**不进 vault**（节点 .md 一个字节没动）
 *    ★4 **回扫之后纪元还在**（`vaultToWorldData` 把 eras 从 base 抄回来了 —— 漏了这一句就会被清空）
 *    ★5 改起止年 → 色带宽度跟着变
 *    ★6 无未捕获异常
 *
 *  前置：node tools/e2e/scale-eras.cjs seed <vaultDir>
 *  起实例（端口 9362）后：LINGKUANG_VAULT=... LK_CDP_PORT=9362 node tools/e2e/scale-eras.cjs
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

const NODE_FILE = () => path.join(VAULT, '星海', '文明年表', '事件', '第一批殖民舰出发.md');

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
  mk('n3000000000001', '第一批殖民舰出发', -3000);
  mk('n3000000000002', '母星信号抵达', 1200);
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

  const mdBefore = fs.existsSync(NODE_FILE()) ? fs.readFileSync(NODE_FILE(), 'utf8') : '';

  /* ── ★1 开面板、加两个纪元 ── */
  await ev(`document.getElementById('lk-era-edit')?.click(); true`);
  const panelOpen = await waitFor(async () => (await ev(`!!document.querySelector('#ep-add')`)) === true);
  check('★1a 点「纪元」打开面板', panelOpen, null);

  await ev(`document.getElementById('ep-add')?.click(); true`);
  await sleep(120);
  await ev(`document.getElementById('ep-add')?.click(); true`);
  await sleep(250);
  const rows = await ev(`document.querySelectorAll('.lk-era-row').length`);
  check('★1b 加出两个纪元行', rows === 2, { rows });

  /* 填第一段：-3000 ~ 1200；第二段：1201 起 */
  const fill = (i, name, start, end) => ev(`(() => {
    const row = document.querySelectorAll('.lk-era-row')[${i}];
    if (!row) return false;
    const set = (k, v) => {
      const inp = row.querySelector('input[data-k="' + k + '"]');
      if (!inp) return;
      inp.value = v;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('name', ${JSON.stringify(name)});
    set('start', ${JSON.stringify(String(start))});
    set('end', ${JSON.stringify(end === undefined ? '' : String(end))});
    return true;
  })()`);
  await fill(0, '第一纪元', -3000, 1200);
  await sleep(150);
  await fill(1, '第二纪元', 1201, undefined);
  await sleep(400);

  const band = await ev(`(() => ({
    segs: [...document.querySelectorAll('.tl-era__seg')].map((el) => ({ left: el.style.left, width: el.style.width, title: el.getAttribute('title') })),
    bandExists: !!document.getElementById('lk-era-band'),
  }))()`);
  check('★1c 轴上出现两段色带、名字对得上',
    band.bandExists === true && band.segs.length === 2
      && band.segs.some((s) => String(s.title).includes('第一纪元'))
      && band.segs.some((s) => String(s.title).includes('第二纪元')),
    band);

  /* ── ★5 改起止年 → 宽度变 ── */
  const w0 = parseFloat(String(band.segs[0]?.width || '0').replace('px', ''));
  await fill(0, '第一纪元', -3000, 2000);
  await sleep(300);
  const w1 = await ev(`parseFloat(document.querySelectorAll('.tl-era__seg')[0]?.style.width || '0')`);
  check('★5 改结束年 → 色带宽度跟着变', Number.isFinite(w1) && w1 > w0, { before: w0, after: w1 });

  /* ── ★2 缩放后色带跟着变（同一套坐标，不自己算一套） ──
     ⚠️ 用 Alt+滚轮而不是合成拖拽：这个画布的"拖动"搬的是时间指针，平移要空格/中键，
     合成一串 PointerEvent 在无焦点窗口里不一定被当成平移（第一版就这么误判过）。 */
  const wZoomBefore = await ev(`parseFloat(document.querySelectorAll('.tl-era__seg')[0]?.style.width || '0')`);
  await ev(`(() => {
    const wrap = document.querySelector('.tl-wrap');
    const r = wrap.getBoundingClientRect();
    wrap.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -240, altKey: true, clientX: r.left + r.width / 2, clientY: r.top + 200 }));
    return true;
  })()`);
  await sleep(700);
  const wZoomAfter = await ev(`parseFloat(document.querySelectorAll('.tl-era__seg')[0]?.style.width || '0')`);
  check('★2 缩放后色带宽度跟着变（同一套坐标）', Number.isFinite(wZoomAfter) && Math.abs(wZoomAfter - wZoomBefore) > 1, { wZoomBefore, wZoomAfter });

  /* ── ★3 纪元只进 JSON，不进 vault ── */
  const mdAfter = fs.existsSync(NODE_FILE()) ? fs.readFileSync(NODE_FILE(), 'utf8') : '';
  check('★3 节点的 .md 一个字节没动（纪元只进 JSON）', mdAfter === mdBefore, { same: mdAfter === mdBefore });

  /* ── ★4 回扫之后纪元还在 ── */
  const saved = await waitFor(() => {
    try { const j = JSON.parse(fs.readFileSync(DATA, 'utf8')); const ws = j.worldsets['星海']; const tl = ws?.timelines?.['tl-文明年表'] ?? Object.values(ws?.timelines ?? {})[0]; return Array.isArray(tl?.eras) && tl.eras.length === 2; } catch { return false; }
  }, 8000);
  check('★4a 纪元写进了 worldbuilding.json', saved, null);

  /* 外部改一下节点文件 → 触发回扫（vault 为源）→ eras 必须还在 */
  const f = NODE_FILE();
  fs.appendFileSync(f, '\n<!-- rescan probe -->\n', 'utf8');
  await sleep(2500);
  const afterScan = await ev(`(() => ({
    segs: document.querySelectorAll('.tl-era__seg').length,
    titles: [...document.querySelectorAll('.tl-era__seg')].map((el) => el.getAttribute('title')),
  }))()`);
  check('★4b 回扫之后纪元还在（eras 从 base 抄回来了，没被整份替换清空）',
    afterScan.segs === 2 && afterScan.titles.some((t) => String(t).includes('第一纪元')), afterScan);

  /* ── ★10 年份读法：切到「纪元内年」⇒ 刻度与节点年份都按纪元读（只改显示） ── */
  await ev(`document.getElementById('lk-year-unit')?.click(); true`);
  await sleep(600);
  const eraRead = await ev(`(() => ({
    btn: document.getElementById('lk-year-unit')?.textContent ?? '',
    ticks: [...document.querySelectorAll('.tl__axis-label')].map((x) => x.textContent),
    nodeYears: [...document.querySelectorAll('.tl__year')].map((x) => x.textContent),
  }))()`);
  check('★10 切到「纪元内年」：刻度与节点年份都读成「第一纪元 N 年」',
    String(eraRead.btn).includes('纪元') && (eraRead.ticks ?? []).some((t) => t.includes('第一纪元'))
      && (eraRead.nodeYears ?? []).some((t) => t.includes('第一纪元')),
    { btn: eraRead.btn, ticks: (eraRead.ticks ?? []).slice(0, 5), nodeYears: eraRead.nodeYears });
  await ev(`document.getElementById('lk-year-unit')?.click(); true`);   /* 切回绝对年，别影响后面的断言 */
  await sleep(300);

  const errs = await ev(`window.__errs ?? []`);
  check('★6 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
