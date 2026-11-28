/* 灵框 · **示例世界不再越造越多**守卫（第一百五十九轮，2026-11-28）
 *
 *  用户实测：「点看看示例事件后会创建一个示例世界，但是弹窗会再次出现，我现在都创建十多个示例事件了」。
 *  根因不是"按钮坏了"，是**没有幂等 + 没有自愈**：库里已经有一个示例世界（但被回扫清成空世界）时，
 *  点一下又造一个新的；而空卡片还在 ⇒ 人会一直点。
 *
 *  正确的行为（这一轮修的）：
 *    ① 已经有示例世界 ⇒ **切过去**，不造第二个；
 *    ② 那个示例世界如果空了 ⇒ 把 1 条主线 + 9 个事件**补回来**；
 *    ③ 补完立刻落盘（force-save），别等 400ms 防抖被回扫抢先。
 *
 *  前置：`node tools/e2e/seed-sample-world.cjs`
 *  起实例：默认端口 9371
 *  跑：`node tools/e2e/sample-world.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9371';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const SOCKETS = [];

async function connect() {
  let target = null;
  for (let i = 0; i < 120; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  if (!target) throw new Error(`无法连接 CDP ${PORT}`);
  const w = new WebSocket(target.webSocketDebuggerUrl);
  SOCKETS.push(w);
  await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; });
  let id = 0; const pending = new Map();
  w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); w.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description || ''));
    return r.result?.result?.value;
  };
  return { ev };
}

async function main() {
  if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }
  let { ev } = await connect();
  const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  const worlds = () => ev(`[...document.querySelectorAll('.lk-worlds .lk-world, [data-world]')].map((x) => x.textContent.trim()).filter((x) => x && x !== '＋' && x !== '⋯')`);
  const nodes = () => ev(`document.querySelectorAll('.tl__n').length`);
  const hasCard = () => ev(`!!document.querySelector('.tl-empty')`);

  const before = await worlds();
  check('★0 起手就有「新世界」和一个空的「示例 · 白石大陆」', Array.isArray(before) && before.includes('新世界') && before.includes('示例 · 白石大陆'), before);

  /* ── ① 点一下：切到已有的示例世界，并把它补回来 ── */
  const clicked = await ev(`(() => { const b = document.querySelector('[data-tl-act="sample"]'); if (!b) return 'no-btn'; b.click(); return 'ok'; })()`);
  const got = await waitFor(async () => Number(await nodes()) === 9);
  check('★1 点了「先看看示例世界」→ 轴上出现 9 个事件', clicked === 'ok' && got, { clicked, n: await nodes() });
  check('★2 空卡片消失', !(await hasCard()), null);

  const after1 = await worlds();
  check('★3 **没有**造出第二个示例世界（世界数不变）',
    after1.length === before.length && !after1.some((n) => /^示例 · 白石大陆 \d+$/.test(n)), after1);

  /* ── ② 再点一次（卡片没了，按钮也就没了）——不能因为"还能点"而多造 ── */
  const btnAgain = await ev(`!!document.querySelector('[data-tl-act="sample"]')`);
  check('★4 已经能看到示例了，卡片与按钮都不再出现（没法被连点）', btnAgain === false, null);

  /* ── ③ 落盘：立刻 force-save，vault 里应当有「主线/事件」的 .md ── */
  const tlDir = path.join(VAULT, '示例 · 白石大陆', '主线');
  const wrote = await waitFor(() => fs.existsSync(tlDir) && fs.readdirSync(tlDir).length > 0, 12000);
  check('★5 示例世界立刻落盘（`<世界>/主线/…` 里有文件）', wrote,
    fs.existsSync(tlDir) ? fs.readdirSync(tlDir).slice(0, 4) : 'no-dir');

  /* ── ④ 世界栏里还是那两个世界，没有 "示例 2" 之类 ── */
  const after2 = await worlds();
  check('★6 世界栏最终仍然只有两个世界', after2.length === before.length, after2);

  const errs = await ev(`window.__errs ?? []`);
  check('★7 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  for (const s of SOCKETS) { try { s.close(); } catch { /* 已关 */ } }
  await sleep(80);
  process.exitCode = pass === results.length ? 0 : 1;
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
