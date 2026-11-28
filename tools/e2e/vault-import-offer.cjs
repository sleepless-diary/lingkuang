/* 灵框 · **库的读法提示**守卫（第一百五十三轮，2026-11-28）
 *
 *  用户的库是两层（`设定/第一世界/{时间线.md, 历史/…}`），而默认读法是「顶层目录 = 一个世界」。
 *  灵框启动时该**问一次**：按 `设定/` 打开，还是保持现状？
 *  - 「按 `设定/` 打开」⇒ 写 `<vault>/.lingkuang/vault.json`（只写读法、不动笔记）→ 重载，世界变成两个；
 *  - 「保持现状」⇒ 不写文件，并记住（同一个库不再问）。
 *
 *  前置：`node tools/e2e/seed-import-offer.cjs`
 *  起实例：见 tools/e2e/README.md（默认端口 9363）
 *  跑：`node tools/e2e/vault-import-offer.cjs`
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const PORT = process.env.LK_CDP_PORT || '9363';
const CFG = path.join(VAULT, '.lingkuang', 'vault.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

let ws; let send; let ev;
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
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description || ''));
    return r.result?.result?.value;
  };
}
const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };
const BANNER = `document.querySelector('[data-alert="vault-import"]')`;
const BTNS = `[...document.querySelectorAll('[data-alert="vault-import"] .lk-alert-btn')]`;
const WORLDS = `[...document.querySelectorAll('#cx-list .ed-tworld .ed-tlabel')].map((x) => x.textContent.trim())`;

async function main() {
  if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }
  await connect();
  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  /* ── ① 横幅出现，说清是哪一层 ── */
  const shown = await waitFor(async () => !!(await ev(`!!${BANNER}`)));
  const title = shown ? String(await ev(`${BANNER}?.querySelector('.lk-alert-title')?.textContent ?? ''`)) : '';
  check('★1 启动后出现「这个库该怎么读」的横幅', shown && title.includes('设定'), title);

  const btns = shown ? await ev(`${BTNS}.map((b) => b.textContent.trim())`) : [];
  check('★2 两个出口：「按 设定/ 打开」（主操作）与「保持现状」',
    Array.isArray(btns) && btns.length === 2 && btns[0].includes('设定') && btns[1].includes('保持'), btns);
  check('★3 主按钮是第一个', shown ? !!(await ev(`${BTNS}[0]?.classList.contains('is-primary')`)) : false, null);

  /* ── ② 「保持现状」：不写配置、记住不再问 ── */
  await ev(`${BTNS}[1]?.click(); true`);
  await sleep(600);
  check('★4 点「保持现状」后横幅消失', !(await ev(`!!${BANNER}`)), null);
  check('★5 没有写出读法文件', !fs.existsSync(CFG), CFG);

  await ev(`window.location.reload(); true`);
  await sleep(6000);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await sleep(1500);
  check('★6 重载后不再问同一个库（记住了）', !(await ev(`!!${BANNER}`)), null);

  /* ── ③ 清掉记忆 → 横幅回来 → 点「按 设定/ 打开」 ── */
  await ev(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('lingkuang-import-asked:')) localStorage.removeItem(k); return true; })()`);
  await ev(`window.location.reload(); true`);
  await sleep(6000);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  const back = await waitFor(async () => !!(await ev(`!!${BANNER}`)));
  check('★7 清掉记忆后横幅回来', back, null);

  await ev(`${BTNS}[0]?.click(); true`);
  const wrote = await waitFor(() => fs.existsSync(CFG), 8000);
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { cfg = null; }
  check('★8 点「按 设定/ 打开」写出了 `.lingkuang/vault.json`（worldsBase=设定）',
    wrote && !!cfg && cfg.worldsBase === '设定', cfg);

  /* 页面会重载：等它起来再读世界 */
  await sleep(6000);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await ev(`document.querySelector('[data-tool="codex"]')?.click(); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('#cx-list .ed-tworld').length`)) >= 2);
  const worlds = await ev(WORLDS);
  check('★9 重载后世界变成「第一世界」「第二世界」（不再是 设定）',
    Array.isArray(worlds) && worlds.includes('第一世界') && worlds.includes('第二世界') && !worlds.includes('设定'), worlds);
  check('★10 读法定了之后横幅不再出现', !(await ev(`!!${BANNER}`)), null);

  const errs = await ev(`window.__errs ?? []`);
  check('★11 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
