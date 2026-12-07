/* 不变量：正文里的 `[[双链]]` 是**能用的** —— 打得出来、点得进去、断链看得出来。
 *
 *  背景（2026-12-07，第一百七十三轮）：用户定了「手机端要能读设定、要能画关系图」，
 *  图靠双链长出来，而他的库里现在一条都没有。手打名字不现实 ⇒ 先把输入这条路做顺。
 *
 *  五条断言：
 *    ① 打 `[[` 弹候选（候选 = 当前世界的节点标题 + 实体名字）
 *    ② 继续打字会过滤；回车插入的是 `[[名字]]`，且弹窗关掉
 *    ③ 预览里渲染成可点链接，认得的不是红链
 *    ④ 点链接跳到那条条目
 *    ⑤ 不存在的目标画成红链（`is-missing`）—— 红链是"待建的活"，不是错误
 *
 *  前置：node tools/e2e/seed-wikilink.cjs（并让应用指向同一套夹具）
 *  跑法：LK_CDP_PORT=NNNN node tools/e2e/wikilink.cjs
 */
'use strict';

const PORT = process.env.LK_CDP_PORT || '9347';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra === undefined ? '' : '   ' + JSON.stringify(extra)));
}

async function connect() {
  let list = null;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      list = await r.json();
      if (list && list.length) break;
    } catch (e) { /* 还没起来 */ }
    await sleep(300);
  }
  if (!list || !list.length) throw new Error('连不上调试端口 ' + PORT);
  const page = list.find((p) => p.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const waiters = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
  };
  const send = (method, params) => new Promise((res) => {
    const mid = ++id;
    waiters.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable', {});
  return { ws, ev };
}

async function waitFor(ev, expr, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await ev(expr)) return true;
    await sleep(120);
  }
  return false;
}

(async () => {
  const { ws, ev } = await connect();
  try {
    check('界面起来了', await waitFor(ev, '!!document.querySelector("[data-tool=\\"codex\\"]")'));
    await ev('document.querySelector(\'[data-tool="codex"]\').click()');
    await sleep(400);

    const rows = await ev('document.querySelectorAll("[data-act=\\"entity\\"]").length');
    check('设定库树里列出了实体', rows >= 1, rows);

    const clicked = await ev(`(() => {
      const r = Array.from(document.querySelectorAll('[data-act="entity"]')).find((x) => x.textContent.includes('艾拉'));
      if (!r) return false; r.click(); return true;
    })()`);
    check('点中 艾拉', clicked);
    check('正文编辑器挂上了', await waitFor(ev, '!!document.querySelector(".lkmd-src")'));

    /* ① 打 [[ —— 弹窗出现，候选里有 维斯莱特 */
    const opened = await ev(`(() => {
      const ta = document.querySelector('.lkmd-src');
      ta.focus();
      ta.value = '她来自 [[';
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      const pop = document.querySelector('.lk-wlsug');
      return { hidden: pop ? pop.hidden : null, rows: document.querySelectorAll('.lk-wlsug__row').length };
    })()`);
    check('① 打 [[ 弹出候选', opened && opened.hidden === false && opened.rows > 0, opened);

    const names = await ev('Array.from(document.querySelectorAll(".lk-wlsug__name")).map((x) => x.textContent)');
    check('① 候选含 维斯莱特', Array.isArray(names) && names.includes('维斯莱特'), names);

    /* ② 过滤 + 回车插入 */
    const typed = await ev(`(() => {
      const ta = document.querySelector('.lkmd-src');
      ta.value = '她来自 [[维斯';
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return Array.from(document.querySelectorAll('.lk-wlsug__name')).map((x) => x.textContent);
    })()`);
    check('② 输入 维斯 过滤到一条', typed.length === 1 && typed[0] === '维斯莱特', typed);

    const after = await ev(`(() => {
      const ta = document.querySelector('.lkmd-src');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const pop = document.querySelector('.lk-wlsug');
      return { value: ta.value, popHidden: pop ? pop.hidden : null };
    })()`);
    check('② 回车插入 [[维斯莱特]]', after.value === '她来自 [[维斯莱特]]', after.value);
    check('② 插入后弹窗关掉', after.popHidden === true);

    /* ③ 预览里的可点链接 */
    await ev('document.querySelector(\'.lkmd-mode[data-md-mode="prev"]\').click()');
    await sleep(300);
    const link = await ev(`(() => {
      const a = document.querySelector('.lkmd-prev a.lk-wikilink');
      return a ? { name: a.dataset.name, missing: a.classList.contains('is-missing') } : null;
    })()`);
    check('③ 预览里渲染成链接', !!link && link.name === '维斯莱特', link);
    check('③ 认得的链接不是红链', link && link.missing === false);

    /* ④ 点它跳到那条实体（选中态落在左树那一行上） */
    await ev('document.querySelector(".lkmd-prev a.lk-wikilink").click()');
    await sleep(500);
    const jumped = await ev(`(() => {
      const on = document.querySelector('[data-act="entity"].is-on, [data-act="entity"].is-active');
      return on ? on.textContent.trim() : null;
    })()`);
    check('④ 点链接跳到 维斯莱特', !!jumped && jumped.includes('维斯莱特'), jumped);

    /* ⑤ 断链画成红链 */
    await ev('document.querySelector(\'.lkmd-mode[data-md-mode="src"]\').click()');
    await sleep(150);
    await ev(`(() => {
      const ta = document.querySelector('.lkmd-src');
      ta.focus();
      ta.value = '见 [[没建的东西]]。';
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.blur();
    })()`);
    await ev('document.querySelector(\'.lkmd-mode[data-md-mode="prev"]\').click()');
    await sleep(300);
    const miss = await ev(`(() => {
      const a = document.querySelector('.lkmd-prev a.lk-wikilink');
      return a ? { name: a.dataset.name, missing: a.classList.contains('is-missing') } : null;
    })()`);
    check('⑤ 不存在的目标画成红链', !!miss && miss.missing === true, miss);
  } finally {
    ws.close();
  }
  const bad = results.filter((x) => !x).length;
  console.log(`\n${bad === 0 ? '✓ 全过' : '✗ 有失败'}：${results.length - bad} / ${results.length}`);
  process.exit(bad === 0 ? 0 : 1);
})().catch((e) => { console.error('ERR', e && e.message); process.exit(2); });
