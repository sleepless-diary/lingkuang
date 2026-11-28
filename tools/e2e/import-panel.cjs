/* 灵框 · **导入面板**的线上守卫（第一百五十八轮，2026-11-28）
 *
 *  守的是整条入口：点左栏「导入」→ 选文件夹（测试走 `LINGKUANG_TEST_IMPORT_DIR`，绕开原生对话框）
 *  → 看到候选读法与预览 → 勾掉一条 → 导入 → 重载后 vault 里真的多出世界 / 时间线 / 条目 / 原件，
 *  并且读法记进了 `.lingkuang/import-profile.json`。
 *
 *  前置：`node tools/e2e/seed-import-files.cjs`（在 $TEMP/lk-import-src 造 3 个 txt）
 *  起实例：需要 `LINGKUANG_TEST_IMPORT_DIR` 指向那个目录；默认端口 9364
 *  跑：`node tools/e2e/import-panel.cjs`
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const VAULT = process.env.LINGKUANG_VAULT;
const SRC = process.env.LINGKUANG_TEST_IMPORT_DIR || path.join(os.tmpdir(), 'lk-import-src');
const PORT = process.env.LK_CDP_PORT || '9364';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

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
  return { send, ev };
}

async function main() {
  if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }
  let { ev } = await connect();
  const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(200); } return false; };

  await sleep(1500);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  /* ── ① 打开面板 ── */
  const opened = await ev(`(() => { const b = document.querySelector('[data-tool="import"]'); if (!b) return 'no-button'; b.click(); return !!document.getElementById('lk-import-panel'); })()`);
  check('★1 左栏有「导入」且点开是悬浮面板', opened === true, opened);

  /* ── ② 选文件夹 → 文件数 ── */
  await ev(`document.getElementById('lk-import-pick')?.click(); true`);
  const picked = await waitFor(async () => {
    const t = String(await ev(`document.getElementById('lk-import-panel')?.textContent ?? ''`));
    return t.includes('3 个文件');
  });
  const pickText = String(await ev(`document.getElementById('lk-import-panel')?.textContent ?? ''`));
  check('★2 选完文件夹显示 3 个文件 + 路径', picked && pickText.includes(SRC), pickText.slice(0, 120));

  /* ── ③ 候选读法 + 预览 ── */
  await waitFor(async () => Number(await ev(`document.querySelectorAll('#lk-import-panel input[name="lk-import-mode"]').length`)) >= 1);
  const candLabel = String(await ev(`document.querySelector('#lk-import-panel input[name="lk-import-mode"]')?.parentElement?.textContent ?? ''`));
  check('★3 候选读法的选项名写的是结果（世界/设定/时间线）',
    /个世界/.test(candLabel) && /条设定/.test(candLabel), candLabel);
  const preview = String(await ev(`document.getElementById('lk-import-panel')?.textContent ?? ''`));
  check('★4 预览里有世界名「灰港」与条目「阿岚」', preview.includes('灰港') && preview.includes('阿岚'), null);

  /* ── ④ 勾掉一条 → 底部计数减少 ── */
  const beforeCount = Number(await ev(`(() => { const m = (document.getElementById('lk-import-panel')?.textContent || '').match(/会写入 (\\d+) 条设定/); return m ? Number(m[1]) : -1; })()`));
  await ev(`(() => { const cbs = [...document.querySelectorAll('#lk-import-panel input[data-entry]')]; const hit = cbs.find((c) => (c.parentElement?.textContent || '').includes('城墙')); if (!hit) return false; hit.checked = false; hit.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const afterCount = Number(await ev(`(() => { const m = (document.getElementById('lk-import-panel')?.textContent || '').match(/会写入 (\\d+) 条设定/); return m ? Number(m[1]) : -1; })()`));
  check('★5 取消勾选「城墙」后，底部计数少 1', beforeCount > 0 && afterCount === beforeCount - 1, { beforeCount, afterCount });

  /* ── ⑤ 导入 → 重载 → 文件真的落进 vault ── */
  await ev(`document.getElementById('lk-import-go')?.click(); true`);
  await sleep(7000);
  ({ ev } = await connect());
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);

  const worldDir = path.join(VAULT, '灰港');
  check('★6 vault 里出现了世界目录「灰港」', exists(worldDir), worldDir);
  const tlFile = path.join(worldDir, '时间线.md');
  const tlText = read(tlFile);
  check('★7 时间线写成索引格式（`80年：灰港建成`）', /^80年：灰港建成$/m.test(tlText) && /^312年：第一次封港$/m.test(tlText), tlText.split('\n').filter((l) => /年：/.test(l)));
  check('★8 阿岚 落成实体文件（字段进 frontmatter）',
    /^种族: 人类$/m.test(read(path.join(worldDir, '_设定', '设定', '阿岚.md'))), null);
  check('★9 被取消勾选的「城墙」没有落成文件', !exists(path.join(worldDir, '_设定', '设定', '城墙.md')), null);
  check('★10 原件进世界父目录下的 `_原始/`（3 份，内容与源文件一致）',
    ['world.txt', 'people.txt', 'story.txt'].every((n) => read(path.join(VAULT, '_原始', n)) === read(path.join(SRC, n))),
    ['world.txt', 'people.txt', 'story.txt'].map((n) => read(path.join(VAULT, '_原始', n)).length));
  const prof = read(path.join(VAULT, '.lingkuang', 'import-profile.json'));
  check('★11 读法记进 `.lingkuang/import-profile.json`（含 candidateId）', /candidateId/.test(prof), prof.slice(0, 80));

  const errs = await ev(`window.__errs ?? []`);
  check('★12 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(` 
${pass}/${results.length} 通过`);
  /* 干净退出：直接 process.exit 会在 libuv 收尾时撞断言（实测 0xC0000409），
     先把 WebSocket 关掉、让事件循环自然空掉，再用 exitCode 表达结果。 */
  for (const s of SOCKETS) { try { s.close(); } catch { /* 已关 */ } }
  await sleep(80);
  process.exitCode = pass === results.length ? 0 : 1;
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });


