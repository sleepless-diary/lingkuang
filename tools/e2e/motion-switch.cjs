/* 动效（切换类）：切工具 / 开面板 / 弹窗 / 页签 —— 每一处都要**证明动画真的在跑**，
 * 而不是「看起来有」。所以断言读的是元素自己 `getAnimations()` 的 animationName + 时长 + 延迟
 * （CDP 里能直接读到 CSS 动画对象），外加「动画收尾不残留」（opacity=1 / transform=none
 * —— 停在半透明或偏移的动画比没有动画更糟，界面会像坏了）。
 *
 * 规格来源：design-system/DESIGN.md 第 7 节（慢、呼吸感、不 snappy）与 design-system/tokens.css
 * 的 --motion-* 令牌（入场 640ms = DESIGN.md:157 Waking fade 自己的时长，错峰 100ms/项）。
 * **prefers-reduced-motion 降级**也在这里验（DESIGN.md:159：关掉错峰，只留短淡入）——
 * 用 CDP 的 Emulation.setEmulatedMedia 模拟系统偏好。
 *
 * ⚠️ 入场挂在哪（用户 2026-09-12 反馈「切工具闪一下 + 元素没错开」后定的）：**整块容器不播动画**
 * （实测抓帧：容器半透明那一帧整片面板发灰 = 用户说的"闪"），改由工具根部的顶层块用
 * `cascadeIn()` 一次性错峰；因此本脚本既验「子项在错峰」也验「容器上没有动画」（★2/★6/★8）。
 *
 * 用法：先跑 seed-motion.cjs，起应用，再跑本脚本（见 tools/e2e/README.md）。
 *
 * ⚠️ **环境事实（踩过）**：测试实例用 `LINGKUANG_TEST_WINDOW_NOFOCUS=1`（showInactive）起，
 * 渲染进程的 `document.visibilityState` 是 `hidden` ⇒ **CSS 动画不推进**：`playState` 是
 * `running`，但 `currentTime` 永远是 0、计算样式停在起点（opacity 0 / translateY 8px）。
 * 所以「等 700ms 再读计算样式要求 opacity=1」这种断言在这个环境里**天然不可靠**
 * （偶尔被截图强制出帧才会推进，表现为随机挂）。本脚本因此分三步断言，都不依赖墙钟：
 *   ① 参数对不对：animationName / 时长 / 延迟 / playState（点击的同一个同步块里读）
 *   ② 真的会动：`Page.captureScreenshot` 出一帧，然后要 **animationend 事件**（动画播到结尾才会触发）。
 *      ⚠️ 不能读 `currentTime > 0`：实测这一帧往往**直接把动画推到结尾**（读完是"已播完"），
 *      中途态根本抓不到（早期版本就是这么随机挂的）。
 *   ③ 终态不残留：`anim.finish()` 把动画推到结尾，再读计算样式（opacity 必须回到 1）
 */
const PORT = process.env.LK_CDP_PORT || '9334';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(n, ok, extra) { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`); }

async function main() {
  let target = null;
  for (let i = 0; i < 120; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl); if (target) break; } catch {}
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
  /** 读某元素身上**正在跑或已生效**的 CSS 动画（name/时长/延迟/状态） */
  const anims = (sel) => ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    return el.getAnimations().map((a) => ({ name: a.animationName, dur: a.effect.getTiming().duration, delay: a.effect.getTiming().delay, state: a.playState }));
  })()`);
  /** 点击 + **同一个同步块里**读动画：click → openTool → enter() 全是同步的，这一刻 playState 必然是 running */
  const clickAnims = (clickExpr, sel) => ev(`(() => {
    ${clickExpr}
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    return el.getAnimations().map((a) => ({ name: a.animationName, dur: a.effect.getTiming().duration, delay: a.effect.getTiming().delay, state: a.playState }));
  })()`);
  /** 点击 + 同一同步块里读**某个容器的所有子项**的动画（错峰是靠序号给的，所以要看每个子项） */
  const clickChildAnims = (clickExpr, parentSel) => ev(`(() => {
    ${clickExpr}
    const p = document.querySelector(${JSON.stringify(parentSel)});
    if (!p) return null;
    return [...p.children].map((el) => el.getAnimations().map((a) => ({ name: a.animationName, dur: a.effect.getTiming().duration, delay: a.effect.getTiming().delay, state: a.playState })));
  })()`);
  /** 终态不残留：把动画 `finish()` 推到结尾，再读计算样式（必须回到「不透明 + 无偏移」）。
   *  窗口隐藏时动画不推进（见文件头的环境事实），所以不能靠"等一会儿"——那会随机挂。 */
  const settled = (sel) => ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    el.getAnimations().forEach((a) => { try { a.finish(); } catch (e) { /* 无限循环的动画不能 finish */ } });
    const cs = getComputedStyle(el);
    return { opacity: cs.opacity, transform: cs.transform };
  })()`);
  /** 读某容器**所有子项**身上的动画（错峰是按子项给的，所以要逐个看）。注意
   *  `element.getAnimations()` 默认**不含**后代（subtree 默认 false），所以容器自己的动画
   *  与子项的动画能分开验 —— 「容器不许播（会闪）」和「子项要错峰播」都要能证明。 */
  const childAnims = (parentSel) => ev(`(() => {
    const p = document.querySelector(${JSON.stringify(parentSel)});
    if (!p) return null;
    return [...p.children].map((el) => el.getAnimations().map((a) => ({ name: a.animationName, dur: a.effect.getTiming().duration, delay: a.effect.getTiming().delay, state: a.playState })));
  })()`);
  /** 子项终态：逐个 finish() 后读计算样式（每个块都必须回到不透明 + 无偏移） */
  const settledKids = (parentSel) => ev(`(() => {
    const p = document.querySelector(${JSON.stringify(parentSel)});
    if (!p) return null;
    return [...p.children].map((el) => {
      el.getAnimations().forEach((a) => { try { a.finish(); } catch (e) {} });
      const cs = getComputedStyle(el);
      return { opacity: cs.opacity, transform: cs.transform };
    });
  })()`);
  /** 强制出几帧：`Page.captureScreenshot` 会让渲染进程真的产生帧，动画的 currentTime 才会前进 */
  const forceFrames = async (n = 6) => {
    for (let i = 0; i < n; i++) { await send('Page.captureScreenshot', { format: 'jpeg', quality: 10 }); await sleep(60); }
  };
  /** 动画已经推进了多少毫秒（证明它不只是"被声明了"，而是真的在动）。
   *  ⚠️ 这个环境里**读中间态不可靠**：hidden 页面下动画不自己推进，而**第一帧往往直接把动画
   *  推到结尾**（实测：出一帧后 currentTime 不是 0 而是"已播完"、类也已被清）。
   *  所以正式断言不靠它，改用 `window.__ends`（animationend 事件）当"真的跑过"的证据。 */
  const playedMs = (sel) => ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    return el.getAnimations().map((a) => (a.currentTime === null ? null : Math.round(a.currentTime)));
  })()`);
  const waitFor = async (expr, ms = 6000) => {
    for (let i = 0; i < ms / 150; i++) { if (await ev(expr)) return true; await sleep(150); }
    return false;
  };
  const tabAnims = () => ev(`[...document.querySelectorAll('.lk-tl-tabs > .lk-tl-tab[data-tl]')].map((el) => el.getAnimations().map((a) => ({ name: a.animationName, dur: a.effect.getTiming().duration, delay: a.effect.getTiming().delay })))`);

  await sleep(1500);
  /* 环境钉死：动画时长由 --motion-* 令牌决定，而系统的「减少动效」偏好会让令牌降级
     ⇒ 先显式设为 no-preference（设计系统的默认档），★11 再翻成 reduce 验降级。
     不钉死的话同一套件在不同机器上会得出不同数字（本机首次跑就踩到过）。 */
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await sleep(200);
  await ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); true`);
  /* 记下每一次 animationend（动画名 / 目标 / 目标的父元素）：这是"动画真的播到结尾"的硬证据。
     隐藏窗口里动画不推进，帧被吞掉或动画从未启动时都不会有事件 —— 所以它比读中间态可靠。 */
  await ev(`(() => {
    window.__ends = [];
    document.addEventListener('animationend', (e) => {
      const el = e.target;
      window.__ends.push([e.animationName, el.id || el.className || el.tagName,
        el.parentElement ? (el.parentElement.id || el.parentElement.className) : null]);
    }, true);
    return true;
  })()`);

  /* ── ① 切工具：设定库 ───────────────────────────────────────────── */
  /* 工具是动态 import 的，DOM 建好之后 registry 才给它的顶层块挂上**一次性错峰**，所以这里
     没法跟点击写在同一个同步块里（那一刻 #cx-root 还不存在）——「点完 → 等它出现 → 再读子项」。
     窗口隐藏时动画不自己推进（见文件头），晚一点读到的仍是起点状态，读数反而稳定。 */
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`);
  const okRender = await waitFor(`!!document.querySelector('#cx-root')`);
  const a1 = await childAnims('#cx-root');
  const hostAnim = await anims('#lk-module-view');
  /* ⚠️ 只看**真的播了动画**的块：`cascadeIn` 会跳过没有盒子的子项（工作台里没消息时的
     `#cx-msg`、没提示时的 `#cx-hint` 都是 `display:none`），它们不占错峰序号。
     按下标硬读就会读到空数组（2026-09-13 加了 `#cx-hint` 之后本套件当场挂 ★1/★13，就是这个原因）。 */
  const played1 = (a1 || []).filter((x) => x.length);
  /* ⚠️ 别写死"至少三块"：块数是 UI 结构，会随界面增删变化（2026-09-13 撤掉工作台那一行页签之后，
     工作台只剩"标题行 + 三栏主体"两块）。要钉的是**节奏**：第 i 块迟 i×100ms。 */
  const delays1 = played1.map((x) => x[0]?.delay);
  check('★1 切工具：工具的顶层块逐个错峰入场（lk-wake / 640ms / 延迟 0·100·200…）',
    Array.isArray(a1) && played1.length >= 2 && played1[0]?.[0]?.name === 'lk-wake' && played1[0]?.[0]?.dur === 640
      && played1[0]?.[0]?.state === 'running' && delays1.every((d, i) => d === i * 100), a1);
  check('★2 主区容器上**没有**动画（整块淡入正是"闪一下"的来源，也盖掉了元素错峰）',
    Array.isArray(hostAnim) && hostAnim.length === 0, hostAnim);

  const listCount = await ev(`document.querySelectorAll('#cx-list [data-cx-id]').length`);
  check('★3 动画不影响渲染：工具内容真的出来了（设定库 + 左列条目）', okRender && listCount >= 1, { okRender, listCount });

  /* ★4 真的在动：这个环境里 CSS 动画不自己推进（见文件头），而且**出一帧就可能把它直接推到
     结尾**（实测：截图后 currentTime 已是"播完"、类也被清），所以不赌"读到中间态"。
     改成要 animationend 事件：动画真的播到结尾才会触发；帧被吞掉、动画从未启动都不会来。
     ⚠️ **只打一帧是不够的**（实测：单张 `Page.captureScreenshot` 后 `__ends` 仍然是空的 —— 隐藏页面
     要连续几帧才走完动画生命周期），所以按铁律 6 的姿势用 `forceFrames()` 连打。
     顺便这一条也证明了错峰收手是**靠动画播完**触发的，不是靠那个 2500ms 兜底定时器。 */
  /* ⚠️ 隐藏窗口里只有"出帧"才推进会画（铁律 6），而**出帧本身不稳**：同一套件连跑两次，
     一次 6 帧就把动画推到底（收到 animationend），一次 6 帧纹丝不动（`__ends` 是空数组）
     ⇒ ★4 随机挂。改成**出帧到事件出现为止**：多打几轮，只要有一帧真的推进了就会留下事件。
     断言本身没放宽 —— 仍然要求真的收到「lk-wake 在 cx-root 的一级块上播完」的证据。 */
  let ends = [];
  for (let i = 0; i < 8 && !ends.some((x) => x[0] === 'lk-wake' && x[2] === 'cx-root'); i++) {
    await forceFrames(3);
    await sleep(150);
    ends = (await ev(`window.__ends`)) || [];
  }
  check('★4 出一帧后入场动画真的播完了（收到 lk-wake 的 animationend，目标是工具的一级块）',
    Array.isArray(ends) && ends.some((x) => x[0] === 'lk-wake' && x[2] === 'cx-root'), ends);

  /* ★5 终态不残留：finish() 把动画推到结尾 → 每个块都必须回到 opacity=1 / transform=none
     （停在半透明或偏移的动画比没有动画更糟，界面看着像坏了） */
  const s1 = await settledKids('#cx-root');
  check('★5 动画终态不残留（finish 后每个块 opacity=1 且 transform=none）',
    Array.isArray(s1) && s1.length >= 3 && s1.every((x) => x.opacity === '1' && (x.transform === 'none' || x.transform === 'matrix(1, 0, 0, 1, 0, 0)')), s1);

  /* ★6 一次性错峰必须**自己收手**：播完把类与行内延迟都清掉。不清的话工具下次整块重渲染
     （codex 是 `host.innerHTML = …` 全重来）时，新建的子项会带着旧延迟再播一遍 = 改个字段闪一下。 */
  await forceFrames(8);
  await sleep(300);
  const cleaned = await ev(`(() => {
    const p = document.querySelector('#cx-root');
    if (!p) return null;
    return {
      cls: p.classList.contains('lk-enter-stagger'),
      delays: [...p.children].map((el) => el.style.animationDelay),
      anims: [...p.children].reduce((n, el) => n + el.getAnimations().length, 0),
    };
  })()`);
  check('★6 错峰播完自动收手（类与行内延迟都已清掉、动画对象归零）',
    cleaned && cleaned.cls === false && cleaned.delays.every((d) => d === '') && cleaned.anims === 0, cleaned);

  /* ── ② 换个工具：容器一样不许播（每个工具都不闪） ──
      ⚠️ 这里以前点的是 `settings`。自 2026-09-13 起**设置是面板型工具**（悬浮面板，不接管主区，
      `src/ui/settings-panel.ts`），点它根本不会切工具 ⇒ 换成同样走动态 import 的 `schema`。
      「设置不改主区」那条不变量由 `tools/e2e/settings-panel.cjs` 守。 */
  const a2 = await clickAnims(`document.querySelector('[data-tool="schema"]').click();`, '#lk-module-view');
  check('★7 换工具时主区容器依然无动画（结构体管理也不会闪）', Array.isArray(a2) && a2.length === 0, a2);

  /* ── ③ 切回设定库：错峰要能**重播**（同一处连续切换最容易只播一次）。
     顺带守着「慢工具在切走之后才渲染完 → 把新工具盖掉」那条竞态：这里的 settings 是"刚点完
     立刻就切走"，正是它的触发条件（修复见 registry.ts 的 openTool 里那段说明）。 ── */
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`);
  await waitFor(`!!document.querySelector('#cx-root')`);
  const a2b = await childAnims('#cx-root');
  /* 只挑**真的播了动画**的块（同上：`#cx-hint`/`#cx-msg` 没内容时是 display:none，不占错峰序号）。 */
  const played8 = (a2b || []).filter((x) => x.length);
  check('★8 切回设定库：错峰入场能重播（第 1 块仍是 lk-wake / running，第 2 块 +100ms）',
    Array.isArray(a2b) && played8.length >= 2 && played8[0]?.[0]?.name === 'lk-wake'
      && played8[0]?.[0]?.state === 'running' && played8[0]?.[0]?.delay === 0 && played8[1]?.[0]?.delay === 100, a2b);

  /* ── ④ 回沙盘：**不再整块淡入**（大块淡入与工具那边同病），沙盘只要求正常显示 ── */
  await ev(`document.querySelector('[data-tool="sandbox"]').click(); true`);
  const a3 = await anims('#lk-sandbox');
  check('★9 回沙盘不再整块淡入（#lk-sandbox 上无动画）+ 模块视图已隐藏',
    Array.isArray(a3) && a3.length === 0
      && (await ev(`document.querySelector('#lk-module-view').style.display === 'none'`)), a3);

  /* ── ⑤ 页签错峰：两个时间线页签的延迟必须是 0 / 50ms ──
     （2026-11-29 起入场由 `playEntryMotion()` 的 `cascadeIn(tabs, 50)` 给，不再是 CSS 的 100ms 台阶） */
  const t1 = await tabAnims();
  const delays = (t1 || []).map((x) => x[0]?.delay);
  check('★10 时间线页签错峰（延迟 0 / 50ms，动画 lk-wake）',
    (t1 || []).length === 2 && delays[0] === 0 && delays[1] === 50 && t1.every((x) => x[0]?.name === 'lk-wake'),
    t1);

  /* ── ⑤ 弹窗：遮罩淡入（快）+ 卡片上浮（--motion-base） ── */
  const a5 = await clickAnims(
    `document.querySelector('.lk-tl-tabs > .lk-tl-tab').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));`,
    '.lk-pop-in'
  );
  const ov = await anims('.lk-overlay-in');
  check('★11 弹窗入场：卡片 lk-pop 320ms + 遮罩 lk-fade 180ms',
    Array.isArray(a5) && a5.some((a) => a.name === 'lk-pop' && a.dur === 320 && a.state === 'running')
      && Array.isArray(ov) && ov.some((a) => a.name === 'lk-fade' && a.dur === 180), { card: a5, overlay: ov });

  await sleep(700);   /* 卡片动画 320ms，等它真的收尾再读计算样式 */
  const s5 = await settled('.lk-pop-in');
  const cancelOk = await ev(`(() => { const b=[...document.querySelectorAll('.lk-pop-in button')].find((x)=>x.textContent==='取消'); if(!b) return false; b.click(); return true; })()`);
  await sleep(150);
  check('★12 弹窗动画终态后可正常操作（finish 后 opacity=1；点取消后遮罩消失）',
    s5 && s5.opacity === '1' && cancelOk && !(await ev(`!!document.querySelector('.lk-pop-in')`)), { s5, cancelOk });

  /* ── ⑥ 工作台「换类别」+ 换条目：**不再**整块重建（用户 2026-09-13 报的「面板刷新」）──
     两条都只重造 `#cx-body` 那一块，所以这里守的是"整块错峰不许再出现"（★13/★14）。
     左栏重做后没有页签了：点另一类别的**那一行**就是"换类别"。套件自足：先把左栏形态复位成
     list 再开工具，免得上一次跑剩的 tree/筛选让行选择器落空。 */
  await ev(`(() => { const k = 'lingkuang-settings'; const s = JSON.parse(localStorage.getItem(k) || '{}'); s.workbenchView = 'list'; localStorage.setItem(k, JSON.stringify(s)); return true; })()`);
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`);
  await waitFor(`!!document.querySelector('#cx-list [data-cx-id]')`);
  await sleep(700);
  /* ⚠️ 必须**轮询等到"工具打开那一次"错峰自己收手**再往下走：隐藏窗口里 animationend 不来，
     类只能等 cascadeIn 的兜底定时器（maxDelay 500 + 2000ms）摘；不干净的基线上
     `#cx-root` 的子项还挂着 `lk-wake`（且类还在），★13/★14 的"不许有整块错峰"就会被它误判 ——
     实测踩到（第一次跑 ★13 报 `stagger:true` + 子项 lk-wake）。同 codex-smooth-switch 的 ★0 做法。 */
  const cleanBase = `(() => { const r = document.querySelector('#cx-root');
    return !!r && !r.classList.contains('lk-enter-stagger')
      && [...r.children].every((c) => !c.style.animationDelay)
      && [...r.children].every((c) => c.getAnimations().length === 0); })()`;
  for (let i = 0; i < 24; i++) { if (await ev(cleanBase)) break; await sleep(250); }
  /** 点一行 + 同一同步块里读「容器子项 / 左列子项 / 内容区行级转场」三处。
   *  ⚠️ CSS 动画与 WAAPI 动画都出现在 `getAnimations()` 里，用 `animationName` 区分：
   *  有名字的是 CSS 类动画（`lk-wake` 那套，这里**不许**有），没名字的是 `el.animate()` 建的行级转场。 */
  const swapProbe = (clickExpr) => ev(`(() => {
    ${clickExpr}
    const map = (els) => [...els].map((el) => el.getAnimations().map((a) => ({ name: a.animationName, dur: a.effect.getTiming().duration, delay: a.effect.getTiming().delay, state: a.playState })));
    const root = document.querySelector('#cx-root');
    const list = document.querySelector('#cx-list');
    const body = document.querySelector('#cx-body');
    if (!root || !list || !body) return { missing: true };
    const rows = [...body.querySelectorAll('[data-cx-row], #cx-props .ed-props > *')].filter((el) => !el.closest('.lk-cx-ghost'));
    const ghostEl = body.querySelector('.lk-cx-ghost');
    return {
      root: map(root.children).filter((x) => x.length),
      list: map(list.children).filter((x) => x.length),
      stagger: root.classList.contains('lk-enter-stagger'),
      ghost: !!ghostEl,
      /* 2026-10-24 第三版（用户：「没有文件切换的感觉」）：换条目 = **整页推走** ——
         幽灵卡 translateX 往左滑出、新内容同步从右推进来，中间永远是一条干净的竖边。
         ⚠️ 早期版本是 clip-path 擦除（当时的字段叫 wipe），后来改成了推走；这里守的必须是**现在这条**
         （translateX 关键帧），否则守卫会一直盯着一个已经不存在的实现报 FAIL。 */
      push: !!ghostEl && ghostEl.getAnimations().some((a) => (a.effect?.getKeyframes?.() ?? []).some((k) => typeof k.transform === 'string' && k.transform !== '')),
      bodyCssAnims: body.getAnimations().filter((a) => a.animationName).map((a) => a.animationName),
      rowN: rows.length,
      rowAnims: rows.reduce((n, el) => n + el.getAnimations().filter((a) => !a.animationName).length, 0),
      rowDelays: rows.map((el) => el.getAnimations().filter((a) => !a.animationName).map((a) => a.effect.getTiming().delay)).filter((x) => x.length),
    };
  })()`);
  const a6 = await swapProbe(`document.querySelector('#cx-list .ed-tnode-item[data-act="node"]').click();`);
  /* 用户 2026-09-13：「从事件节点切换到实体节点时，事件节点保持选中状态，**且面板刷新**」
     ⇒ 换类别现在只重造 `#cx-body` 那一块（见 codex.ts 的 mountBody），整块错峰不该再出现。
     整块错峰的**节奏**断言由 ★1/★8（切工具）覆盖 —— 那条路仍然整块重建。
     换内容的动效本身改成**行级转场**（旧内容幽灵往左退 → 新内容从右淡入，一行比一行晚 10ms），
     参数与设置旋钮由 `tools/e2e/codex-swap-motion.cjs` 细查，这里只守"接力棒交到了它手上"。 */
  check('★13 工作台换类别（设定条目 → 时间线节点）**不重播整块错峰**，改播推走（幽灵层 translateX + 新内容推入）',
    !a6.missing && a6.root.length === 0 && a6.list.length === 0 && a6.stagger === false
      && a6.bodyCssAnims.length === 0 && a6.ghost === true && a6.push === true, a6);

  await sleep(700);
  const a7 = await swapProbe(`document.querySelector('#cx-list [data-cx-id]').click();`);
  const backName = await waitFor(`!!document.querySelector('#cx-name')`);
  check('★14 换回设定条目同样只换内容（无整块错峰 + 推走），且中栏真的换成实体版',
    !a7.missing && a7.root.length === 0 && a7.list.length === 0 && a7.stagger === false
      && a7.bodyCssAnims.length === 0 && a7.ghost === true && a7.push === true && backName === true, { a7, backName });

  /* ── ⑦ 减少动效降级：DESIGN.md:159（关掉错峰，只留短淡入） ── */
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const reduced = await ev(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
  /* 这里顺带守住一个坑：`cascadeIn()` 写的是**行内** animation-delay，行内值压得过媒体查询，
     所以它必须自己读 motionReduced() 把延迟清零（只靠 CSS 降级块是不够的）。 */
  await ev(`document.querySelector('[data-tool="codex"]').click(); true`);
  await waitFor(`!!document.querySelector('#cx-root')`);
  const a8 = await childAnims('#cx-root');
  await sleep(300);
  await ev(`document.querySelector('[data-tool="sandbox"]').click(); true`);
  /* 回沙盘会播一次入场（playEntryMotion）—— 等它跑完再点页签，否则量到的是那次入场的尾巴 */
  await sleep(700);
  /* 点第二个**真页签**（`＋` 也在 .lk-tl-tabs 里，必须按 data-tl 挑，别按下标） */
  await ev(`[...document.querySelectorAll('.lk-tl-tabs > .lk-tl-tab[data-tl]')].find((b) => b.textContent.includes('支线'))?.click(); true`);
  await sleep(120);
  const t2 = await tabAnims();
  check('★15 减少动效：设定库块降级为 lk-fade/200ms；**切页签不再播入场**（用户 2026-11-29 要求）',
    reduced === true
      /* ⚠️ 只挑**真的播了动画**的块：设定库底部那句消息行没消息时是 display:none（不占高度，
         2026-09-13 修「凭空一条滚动条」时改的），它不作动画 ⇒ 空数组不该让 every 判失败。
         块数也别写死：工作台撤掉页签那行之后只剩 2 个可见块（2026-09-13 左栏重做）。 */
      && Array.isArray(a8) && a8.filter((x) => x.length).length >= 2
      && a8.filter((x) => x.length).every((x) => x[0]?.name === 'lk-fade' && x[0]?.dur === 200 && x[0]?.delay === 0)
      && (t2 || []).every((x) => x.length === 0),
    { reduced, tool: a8, tabs: t2 });

  /* 卡片级错峰也必须自己吃降级：cascadeIn 写的是**行内**延迟，媒体查询压不住（motion.ts 里那条注释） */
  await ev(`document.querySelector('[data-tool="inspire"]').click(); true`);
  await waitFor(`document.querySelectorAll('#insp-result > .tool-card').length >= 5`);
  const cardsR = await childAnims('#insp-result');
  check('★21 减少动效：卡片错峰同样归零（lk-fade/200ms、延迟全 0 —— 含行内延迟）',
    Array.isArray(cardsR) && cardsR.length >= 5
      && cardsR.every((c) => c[0]?.name === 'lk-fade' && c[0]?.dur === 200 && c[0]?.delay === 0),
    cardsR?.slice(0, 3));
  /* ⚠️ 这一块把主区切到了灵感触发器，而下一节 ★16 的前提是「沙盘可见」⇒ 必须切回去。
     （第一版就漏了这一步，★16 直接挂在 sandboxVisible=false 上。） */
  await ev(`document.querySelector('[data-tool="sandbox"]').click(); true`);
  await sleep(400);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

  /* ── ⑧ 回归：动效没有把功能弄坏（页签真的切走了） ── */
  const activeTl = await ev(`document.querySelector('.lk-tl-tabs > .lk-tl-tab.is-active')?.textContent`);
  const sandboxVisible = await ev(`document.querySelector('#lk-sandbox').style.display !== 'none' && document.querySelector('#lk-module-view').style.display === 'none'`);
  check('★16 回归：点第二个时间线页签真的切过去了，沙盘仍然可见', String(activeTl ?? '').includes('支线') && sandboxVisible, { activeTl, sandboxVisible });

  /* ── ⑩ 卡片级错峰（灵感触发器）：块**里面**的元素也要一个个出来 ──
     用户的问法：「卡片算同一个元素吗」—— **不算**：卡片在块里面，registry 那趟顶层错峰只到
     「标题栏 / 卡片区 / 联想画布」三块，13 张卡（CHAR_GROUPS 13 组）原本跟着卡片区一起整块出来。
     现在卡片区带 `.lk-own-cascade`（父级**不许**给它整块淡入 —— 又是"洗白 + 错峰被盖"那个病，
     只是下沉一层），由 renderChar 里的 `cascadeIn(卡片区, 50ms, 封顶 720, 起 120)` 给每张卡排阶梯。
     注意 ★18 里父级那三块的延迟是 0 / 100，**跳过的不占序号**（卡片区被跳过 ⇒ 画布仍是 100ms）。 */
  await ev(`document.querySelector('[data-tool="inspire"]').click(); true`);
  const cardsOk = await waitFor(`document.querySelectorAll('#insp-result > .tool-card').length >= 5
    && !!document.querySelector('#insp-scroll')?.classList.contains('lk-enter-stagger')`);
  const cards = await childAnims('#insp-result');
  const gridSelf = await anims('#insp-result');
  const blocks10 = await childAnims('#insp-scroll');
  check('★18 灵感触发器的卡片逐个错峰入场（lk-wake/640ms、阶梯 120·170·220…），卡片区自己不整块淡入',
    cardsOk && Array.isArray(cards) && cards.length >= 5
      && cards.every((c, i) => c[0]?.name === 'lk-wake' && c[0]?.dur === 640 && c[0]?.delay === Math.min(120 + i * 50, 720))
      && Array.isArray(gridSelf) && gridSelf.length === 0
      && Array.isArray(blocks10) && blocks10.length === 3 && blocks10[1]?.length === 0
      && blocks10[0]?.[0]?.delay === 0 && blocks10[2]?.[0]?.delay === 100,
    { cardsOk, n: cards?.length, head: cards?.slice(0, 4), gridSelf, blocks10 });

  /* ★19 **反转**（用户 2026-09-12 二次要求：「重新生成改成无错分的，只有初次进入时才有错分」）。
     理由：点「重新生成」是在盯着卡片等新词，再排 13 张队只会碍事；只有"初次进入"才值得演一次。
     这里必须**同时**断言容器上那个错峰类被摘掉 —— 类只在最后一张动画结束（或 2.5s 兜底）时才清，
     而 ★18 刚打开工具，它多半还挂着；若不清，新卡片会从父类继承 `.lk-enter-stagger > *` 又错峰一遍。
     所以 renderChar 的非动画分支会显式调 stopCascade(卡片区)（见 src/ui/inspire.ts）。 */
  /* ⚠️ `getAnimations()` 会把 **CSS 过渡**也算进去（`CSSTransition` 与 `CSSAnimation` 同一张表）。
     这里要判的是"没有入场动画"，所以必须按 `animationName` 过滤 —— ★23 给变高矮的卡挂了
     height 过渡，不过滤的话本条的 anims 会变成 13（第一版就是这么误报的）。 */
  const rollRes = await ev(`(() => {
    document.querySelector('#insp-roll').click();
    const box = document.querySelector('#insp-result');
    const cards = [...box.children];
    return { n: cards.length, cls: box.classList.contains('lk-enter-stagger'),
      anims: cards.reduce((a, el) => a + el.getAnimations().filter((x) => x.animationName).length, 0),
      inline: cards.filter((el) => el.style.animationDelay).length,
      opacity: cards.length ? getComputedStyle(cards[0]).opacity : null };
  })()`);
  check('★19 点「重新生成」：卡片**无错峰**、直接可见（容器错峰类已摘、零动画、零行内延迟、opacity 1）',
    rollRes && rollRes.n >= 5 && rollRes.cls === false && rollRes.anims === 0 && rollRes.inline === 0 && rollRes.opacity === '1',
    rollRes);

  /* ★20 锁定词条**不重建**卡片（既有设计：只改颜色/高亮）⇒ 元素身份不变 = 不会重播错峰。
     localStorage 里的锁会跨次运行留下，所以断言写的是"高亮状态**变了**"，不假定初始方向。 */
  const lockRes = await ev(`(() => {
    const before = document.querySelector('#insp-result > .tool-card');
    if (!before) return null;
    const row = before.querySelector('.insp-lock').closest('.insp-row');
    const bg0 = row.style.background;
    before.querySelector('.insp-lock').click();
    return { sameEl: before === document.querySelector('#insp-result > .tool-card'), bgChanged: row.style.background !== bg0 };
  })()`);
  check('★20 锁定条目：卡片不重建（元素身份不变 ⇒ 不重播），行高亮照常切换',
    lockRes && lockRes.sameEl === true && lockRes.bgChanged === true, lockRes);

  /* ★23 高度平滑（用户 2026-09-12：「刷新词条的时候高度会变，能不能改成平滑过渡」）。
     起因实测：每张卡的词条数是随机的 ⇒ 卡片高度只有 80/104/128/152 四档，
     点「重新生成」时卡片区**同一个 tick 内**从 570px 跳到 522px（同一行取最高那张，
     所以是整行一起变），下面所有内容跟着"啪"地弹一下。

     ⚠️ 断言的关键（踩过）：过渡会把卡片**钉在旧高度上**，所以「重建后立刻量渲染高度」
     量到的还是旧值 —— 我第一版探针就是这么写的，十轮全报"高度没变"、误以为改动没生效。
     这反而成了免费的中间态证据：同一 tick 里 **样式的目标高度 ≠ 渲染出来的高度**，
     就说明过渡确实在跑（终点已写入、起点还在显示）。
     为了让"高度真的变了"这件事确定发生，这里先把 13 个「词条数」下拉全部设成 1（都变最矮），
     再全部设成各自最大值 + 点「重新生成」⇒ 每行必然至少有一张变高。 */
  await ev(`(() => {
    const set = (v) => document.querySelectorAll('#insp-result .insp-count').forEach((s) => {
      const opt = v === 'max' ? [...s.options].pop().value : v;
      s.value = opt; s.dispatchEvent(new Event('change', { bubbles: true }));
    });
    set('1');
  })()`);
  await ev(`document.querySelector('#insp-roll').click(); true`);
  await waitFor(`document.querySelectorAll('#insp-result > .tool-card .insp-row').length === 0 || [...document.querySelectorAll('#insp-result > .tool-card')].every((c) => c.querySelectorAll('.insp-row').length === 1)`);
  await sleep(1100);   /* 等上一次落位（兜底定时器 900ms） */
  const before23 = await ev(`(() => {
    const box = document.querySelector('#insp-result');
    return { grid: Math.round(box.getBoundingClientRect().height),
      h: [...box.children].map((el) => Math.round(el.getBoundingClientRect().height)) };
  })()`);
  const t23 = await ev(`(() => {
    document.querySelectorAll('#insp-result .insp-count').forEach((s) => {
      s.value = [...s.options].pop().value; s.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const box = document.querySelector('#insp-result');
    const before = ${JSON.stringify(before23.h)};
    document.querySelector('#insp-roll').click();
    const cards = [...box.children].map((el, i) => ({ i, from: before[i],
      rendered: Math.round(el.getBoundingClientRect().height), inline: el.style.height,
      cls: el.classList.contains('lk-h-smooth') }));
    /* 参数要从**真的挂上过渡的那张卡**上读：没变高矮的卡根本没有 .lk-h-smooth，
       读它只会得到默认的 transitionProperty: 'all'（第一版就是这么写错的） */
    const hit = cards.find((c) => c.inline);
    const cs = hit ? getComputedStyle(box.children[hit.i]) : null;
    return { cards, prop: cs ? cs.transitionProperty : '', dur: cs ? cs.transitionDuration : '' };
  })()`);
  const anim23 = (t23?.cards || []).filter((c) => c.inline);
  const still23 = (t23?.cards || []).filter((c) => !c.inline);
  check('★23 点「重新生成」：变高的卡挂上高度过渡（起点钉在旧高度、样式已写目标高度、transition height）',
    anim23.length >= 4 && t23.prop.split(',').map((s) => s.trim()).includes('height') && t23.dur === '0.32s'
      && anim23.every((c) => c.cls === true && Math.abs(c.rendered - c.from) <= 1)
      && still23.every((c) => c.cls === false),
    { nAnimated: anim23.length, head: anim23.slice(0, 3), stillSkipped: still23.length, prop: t23.prop, dur: t23.dur });

  /* 落位：强制出帧 + 等兜底定时器 → 行内高度与类都必须清掉，且**停在目标高度上**（不许回跳/留在半路） */
  for (let i = 0; i < 4; i++) await forceFrames(2);
  await sleep(1000);
  const end23 = await ev(`(() => {
    const box = document.querySelector('#insp-result');
    const targets = ${JSON.stringify(anim23.map((c) => ({ i: c.i, inline: c.inline })))};
    return { leftover: [...box.children].filter((el) => el.style.height || el.classList.contains('lk-h-smooth')).length,
      off: targets.filter((t) => Math.abs(Math.round(box.children[t.i].getBoundingClientRect().height) - parseFloat(t.inline)) > 1).length,
      grid: Math.round(box.getBoundingClientRect().height) };
  })()`);
  check('★23b 高度过渡落位：行内高度清空、类摘掉、每张卡停在目标高度（不回跳）',
    end23.leftover === 0 && end23.off === 0 && end23.grid !== before23.grid,
    { ...end23, gridBefore: before23.grid });

  /* ★24 减少动效下**根本不许挂**过渡：smoothHeights 直接返回（DESIGN.md:159 的语义就是"别动"） */
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const t24 = await ev(`(() => {
    document.querySelectorAll('#insp-result .insp-count').forEach((s) => {
      s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.querySelector('#insp-roll').click();
    const box = document.querySelector('#insp-result');
    return { hung: [...box.children].filter((el) => el.style.height || el.classList.contains('lk-h-smooth')).length,
      rows: [...box.children].map((el) => el.querySelectorAll('.insp-row').length) };
  })()`);
  check('★24 减少动效：点「重新生成」不挂高度过渡（零行内高度、零过渡类），高度直接落位',
    t24 && t24.hung === 0 && t24.rows.every((n) => n === 1), t24);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

  /* ── ⑨ 竞态守卫：慢工具不许在切走之后把新工具盖掉 ──
     工具是「先渲染进**自己那一格**（`.lk-tool-slot`）、再把清理函数交回来」，所以**未缓存**的
     工具完全可能在**已缓存**的 codex 渲染完之后才落地。这里挑 `schema`（本套件从没点过 ⇒
     import 一定没缓存）+ codex（早就缓存了），并把两次点击放进**同一个同步块**，中间一点空档
     都不留 —— 最狠的触发方式。
     修复前实测：2.5 秒后主区仍停在慢工具（工具栏却亮着 codex）；修复见 `src/tools/registry.ts`。 */
  await ev(`document.querySelector('[data-tool="schema"]').click(); document.querySelector('[data-tool="codex"]').click(); true`);
  await sleep(700);
  const race = await ev(`(() => {
    const mv = document.querySelector('#lk-module-view');
    const first = mv.firstElementChild;
    return { slots: mv.querySelectorAll('.lk-tool-slot').length, first: first ? (first.id || first.className) : null,
      cxRoot: !!document.querySelector('#cx-root'), active: document.querySelector('.lk-tool-btn.is-active')?.getAttribute('data-tool') };
  })()`);
  check('★17 同 tick 连点两个工具：主区最终显示的是**后点**的那个（慢工具只剩一格、且已被摘掉）',
    race && race.cxRoot === true && race.active === 'codex' && race.slots === 1 && race.first === 'lk-tool-slot', race);

  const errs = await ev(`window.__errs`);
  check('★22 无未捕获异常', Array.isArray(errs) && errs.length === 0, errs);

  const n = results.filter(Boolean).length;
  console.log(`\n==== ${n}/${results.length} PASS ====`);
  process.exit(n === results.length ? 0 : 1);
}
main().catch((e) => { console.log('FAIL 脚本异常: ' + (e && e.stack || e)); process.exit(2); });

