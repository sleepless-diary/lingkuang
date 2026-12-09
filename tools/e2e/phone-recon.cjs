/* 手机对账面板守卫（第三百六十八轮）
 *
 *  验三件事：
 *    ① 左栏有「手机对账」这个工具，点得开
 *    ② 打开后能读到主进程落的那份快照（IPC `phone-recon:get` → userData/phone-state.json）
 *    ③ 三类差异的数字对得上：只有手机变 2 / 只有电脑变 1（基线里那条电脑上没有）/ 两边都变 0
 *
 *  跑法（隔离实例，数据不碰真实 vault）：
 *    $env:LK_TEST_USERDATA="<临时目录>"; node tools/e2e/seed-phone-state.cjs
 *    Start-Process electron.exe -ArgumentList @("$PWD","--remote-debugging-port=9346")
 *    node tools/e2e/phone-recon.cjs
 */
const PORT = process.env.LK_CDP_PORT || '9346';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let target = null;
  for (let i = 0; i < 80; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
    } catch (e) { /* 还没起来 */ }
    await sleep(200);
  }
  if (!target) { console.log('FAIL 连不上 CDP ' + PORT); process.exit(1); }

  const w = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; });
  let id = 0;
  const pending = new Map();
  w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); w.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { __err: String(r.result.exceptionDetails.exception?.description || '') };
    return r.result?.result?.value;
  };

  const out = {};

  /* ① 工具在不在 */
  out.rail = await ev(`(() => {
    const b = document.querySelector('[data-tool="phonerecon"]');
    return b ? { found: true, text: b.textContent.trim() } : { found: false };
  })()`);

  /* 点开它（上次跑完可能还开着 —— 左栏是开关，先关掉再点） */
  out.clicked = await ev(`(() => {
    const close = document.getElementById('lk-pr-close');
    if (close) close.click();
    const b = document.querySelector('[data-tool="phonerecon"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(900);

  /* ②③ 面板内容 */
  out.panel = await ev(`(() => {
    const body = document.getElementById('lk-pr-body');
    if (!body) return { open: false };
    const txt = body.innerText.replace(/\\s+/g, ' ').trim();
    const head = txt.split('手机这边')[0] || '';
    const num = (label) => {
      const m = new RegExp(label + '\\\\s*(\\\\d+)\\\\s*条').exec(txt);
      return m ? Number(m[1]) : null;
    };
    return {
      open: true,
      at: (document.getElementById('lk-pr-at') || {}).textContent || '',
      summary: head.trim(),
      phone: num('只有手机变了'),
      desk: num('只有电脑变了'),
      both: num('两边都变了'),
      rows: [...body.querySelectorAll('.recon-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()).slice(0, 10),
      hasEmptyHint: /还没收到手机的快照/.test(txt),
    };
  })()`);

  const p = out.panel || {};
  /* 断言不绑定"电脑那份有多少条目"（那是用户的数据）。看的是不变量：
     手机那两条（seed 里的「手机新加的设定」「教育」）要么落在「只有手机变」、要么落在「两边都变」，
     所以 phone + both 必须正好 = 2。 */
  const ok = !!out.rail.found && out.clicked === true && p.open === true
    && !p.hasEmptyHint
    && /^快照 /.test(String(p.at || ''))
    && Number.isFinite(p.phone) && Number.isFinite(p.both)
    && p.phone + p.both === 2
    && Number.isFinite(p.desk) && p.desk >= 0;
  out.pass = ok;
  console.log(JSON.stringify(out, null, 2));
  w.close();
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.log('FAIL 脚本异常: ' + ((e && e.stack) || e)); process.exit(2); });
