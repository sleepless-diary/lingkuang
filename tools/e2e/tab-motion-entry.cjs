/* 灵框 · 页签「只在该播的时候播」守卫（第一百六十一轮，2026-11-29）
 *
 *  用户：「切换世界观/时间线时会播放初始动画，…我想要这个动画只在刚进入面板时播放，
 *        其他操作就是平滑切换」。
 *
 *  所以这里的规格是**三段**：
 *    ★1 刚进入面板（首次挂载）→ 两栏页签依次浮现（lk-wake，延迟 0/50/100…）；
 *    ★2 切时间线页签 → 一帧动画都没有（只有 CSS 颜色过渡，不是入场动画）；
 *    ★3 切世界观页签 → 同上；
 *    ★4 从别的工具切回世界沙盘 → 又播一次入场（这就是"进入面板"）。
 *
 *  起实例：见 tools/e2e/README.md（默认端口 9362）
 *  跑：LK_CDP_PORT=9362 node tools/e2e/tab-motion-entry.cjs
 */
const PORT = process.env.LK_CDP_PORT || '9362';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

async function main() {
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

  /* 只看**入场动画**（CSSAnimation）；`getAnimations()` 也含过渡，按 animationName 过滤 */
  const anims = () => ev(`(() => {
    const q = (s) => [...document.querySelectorAll(s)];
    const out = {};
    out.worlds = q('#lk-world-tabs > *').map((el) => el.getAnimations().filter((a) => a.animationName).map((a) => ({ name: a.animationName, delay: a.effect.getTiming().delay })));
    out.tabs = q('.lk-tl-tabs > *').map((el) => el.getAnimations().filter((a) => a.animationName).map((a) => ({ name: a.animationName, delay: a.effect.getTiming().delay })));
    return out;
  })()`);

  await sleep(1200);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-tl-tabs > .lk-tl-tab[data-tl]').length`)) >= 2);

  /* ★1 首次挂载：两栏都播了入场，且延迟是阶梯（不是全 0）。
     ⚠️ 必须**刷新页面后立刻采**：入场只有 640ms + 延迟，蹲在已启动的实例上测是采不到的
     （第一版就栽在这儿：连上来时动画早跑完了，拿到空数组）。 */
  await send('Page.enable');
  await send('Page.reload', { ignoreCache: false });
  let boot = null;
  for (let i = 0; i < 400; i++) {
    const a = await anims();
    if (a && (a.tabs ?? []).flat().length >= 2) { boot = a; break; }
    await sleep(25);
  }
  const bootTabs = (boot?.tabs ?? []).flat();
  check('★1 首次挂载：时间线页签依次浮现（lk-wake + 阶梯延迟）',
    bootTabs.length >= 2 && bootTabs.every((a) => a.name === 'lk-wake') && new Set(bootTabs.map((a) => a.delay)).size >= 2,
    bootTabs);

  await waitFor(async () => (await ev(`document.querySelectorAll('.lk-tl-tabs > .lk-tl-tab[data-tl]').length`)) >= 2);
  await sleep(1400);   /* 等入场跑完（lk-wake 640ms + 延迟） */

  /* ★2 切时间线：一帧入场动画都没有 */
  await ev(`[...document.querySelectorAll('.lk-tl-tabs > .lk-tl-tab[data-tl]')].at(-1)?.click(); true`);
  await sleep(60);
  const afterTl = await anims();
  check('★2 切时间线页签：不播入场动画（平滑切换）',
    (afterTl?.tabs ?? []).flat().length === 0, afterTl?.tabs);

  /* ★3 切世界观：同样不播 */
  const worlds = await ev(`[...document.querySelectorAll('#lk-world-tabs .lk-world-tab[data-world]')].map((b) => b.dataset.world)`);
  if (Array.isArray(worlds) && worlds.length >= 2) {
    await ev(`(() => {
      const tabs = [...document.querySelectorAll('#lk-world-tabs .lk-world-tab[data-world]')];
      tabs.find((b) => !b.classList.contains('is-active'))?.click();
      return true;
    })()`);
    await sleep(60);
    const afterWorld = await anims();
    check('★3 切世界观页签：不播入场动画（平滑切换）',
      (afterWorld?.worlds ?? []).flat().length === 0 && (afterWorld?.tabs ?? []).flat().length === 0, afterWorld);
  } else {
    check('★3 切世界观页签：不播入场动画（平滑切换）  [跳过：只有一个世界]', true, worlds);
  }

  /* ★4 从设定库切回沙盘 = 重新进入面板 ⇒ 再播一次入场 */
  await sleep(300);
  await ev(`document.querySelector('[data-tool="codex"]')?.click(); true`);
  await sleep(900);
  await ev(`document.querySelector('[data-tool="sandbox"]')?.click(); true`);
  await sleep(120);
  const back = await anims();
  const backTabs = (back?.tabs ?? []).flat();
  check('★4 从别的工具切回沙盘：重新播一次入场（"进入面板"的定义）',
    backTabs.length >= 2 && backTabs.every((a) => a.name === 'lk-wake'), backTabs);

  /* ★5 层级：页签与动作是两套样式（页签无边框方钮、动作有边框方钮） */
  const chrome = await ev(`(() => {
    const w = document.querySelector('#lk-world-tabs .lk-world-tab[data-world]');
    const wAct = document.querySelector('#lk-world-tabs .lk-tab-act');
    const t = document.querySelector('.lk-tl-tabs > .lk-tl-tab[data-tl]');
    const tAct = document.querySelector('.lk-tl-tabs .lk-tab-act');
    const cs = (el) => (el ? getComputedStyle(el) : null);
    return {
      worldTabClass: w?.className ?? null,
      worldActClass: wAct?.className ?? null,
      tlTabClass: t?.className ?? null,
      tlActClass: tAct?.className ?? null,
      actBorder: tAct ? cs(tAct).borderTopWidth + ' ' + cs(tAct).borderStyle : null,
      tabBorder: t ? cs(t).borderTopWidth + ' ' + cs(t).borderStyle : null,
      actH: tAct ? Math.round(parseFloat(cs(tAct).height)) : null,
      actW: tAct ? Math.round(parseFloat(cs(tAct).width)) : null,
    };
  })()`);
  check('★5 层级：世界/时间线都是 .lk-world-tab/.lk-tl-tab，动作是 .lk-tab-act（有边框、24px 方钮）',
    chrome?.worldTabClass?.includes('lk-world-tab') && chrome?.tlTabClass?.includes('lk-tl-tab')
      && chrome?.worldActClass?.includes('lk-tab-act') && chrome?.tlActClass?.includes('lk-tab-act')
      && chrome?.actBorder?.startsWith('1px') && chrome?.actH === 24,
    chrome);

  const errs = await ev(`window.__errs ?? []`);
  check('★6 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
