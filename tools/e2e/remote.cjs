/* 不变量：**手机能读、能说**（第一百七十四轮）。
 *
 *  这套测的是"遥控器"这条链路，不是手机 UI 的像素：
 *    ① 没 token = 401（静态页除外）；带 token 才给数据
 *    ② `/api/state` 吐的是**索引里的条目**（当前世界里有多少条、正文在不在）
 *    ③ `/api/say` → 主进程 → 渲染进程里那套现成助手（这里用 `__lkAgentMock` 假模型）→ 原路流回 SSE
 *    ④ 同一句话会进**同一格会话**（落盘那一路没被绕开）
 *
 *  前置：node tools/e2e/seed-wikilink.cjs；起应用（LINGKUANG_TEST_* 指向同一套夹具）
 *  跑法：LK_CDP_PORT=NNNN node tools/e2e/remote.cjs
 */
'use strict';

const PORT = process.env.LK_CDP_PORT || '9348';
const REMOTE = Number(process.env.LK_REMOTE_PORT || 8788);   /* 桌面应用自己的口（对外那层是 remote-service 的 8787） */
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

async function readSse(res) {
  const out = [];
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let cut = buf.indexOf('\n\n');
    while (cut !== -1) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      let ev = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      let parsed = {};
      try { parsed = JSON.parse(data || '{}'); } catch (e) { parsed = { raw: data }; }
      out.push({ ev, data: parsed });
      cut = buf.indexOf('\n\n');
    }
  }
  return out;
}

(async () => {
  const { ws, ev } = await connect();
  let token = '';
  try {
    check('调试端口连上了', true);
    /* 等远端服务起来（它和窗口一起起） */
    let info = null;
    for (let i = 0; i < 40; i++) {
      info = await ev('window.lingkuangAPI.remoteInfo()');
      if (info && info.ok) break;
      await sleep(250);
    }
    check('远端服务起来了', !!(info && info.ok && info.token), info && { port: info.port, urls: info.urls });
    token = (info && info.token) || '';

    /* ① 没 token = 401；静态页不要 token */
    const noTok = await fetch(`http://127.0.0.1:${REMOTE}/api/state`);
    check('① 没 token 拒绝', noTok.status === 401, noTok.status);
    const page = await fetch(`http://127.0.0.1:${REMOTE}/`);
    const html = await page.text();
    check('① 手机页能打开（不要 token）', page.status === 200 && html.includes('灵框'), page.status);

    /* ② 状态 = 索引里的条目 */
    const st = await fetch(`http://127.0.0.1:${REMOTE}/api/state`, { headers: { 'x-lk-token': token } });
    const state = await st.json();
    check('② /api/state 200', st.status === 200 && state.ok === true);
    const world = (state.worlds || []).find((w) => w.name === '测试世界观') || (state.worlds || [])[0];
    const names = world ? world.entries.map((e) => e.name) : [];
    check('② 条目列表里有艾拉/维斯莱特', names.includes('艾拉') && names.includes('维斯莱特'), names);
    const ell = world && world.entries.find((e) => e.name === '艾拉');
    check('② 带正文（手机上要能读）', !!(ell && String(ell.text || '').trim()), ell && (ell.text || '').slice(0, 20));

    /* ②b 关系图：双链连出来的边（种子夹具里 艾拉 → 维斯莱特） */
    const gr = await fetch(`http://127.0.0.1:${REMOTE}/api/graph?world=${encodeURIComponent(world.name)}`, { headers: { 'x-lk-token': token } });
    const gj = await gr.json();
    const g = (gj && gj.graph) || { nodes: [], edges: [] };
    check('②b 图有边（双链连上了）', g.nodes.length >= 2 && g.edges.length >= 1, { nodes: g.nodes.length, edges: g.edges.length });

    /* ②c 实验室与地图的只读接口（第一百七十七轮） */
    const get = async (p) => (await (await fetch(`http://127.0.0.1:${REMOTE}${p}`, { headers: { 'x-lk-token': token } })).json());
    const schema = await get(`/api/schema?world=${encodeURIComponent(world.name)}`);
    check('②c 结构体：类型里有"角色"', !!(schema.ok && schema.types && schema.types['角色']), Object.keys((schema && schema.types) || {}));
    const lib = await get('/api/lib');
    check('②c 词库：拿到发色分类', !!(lib.ok && Array.isArray(lib.lib['发色']) && lib.lib['发色'].length > 0), !!lib.lib && Object.keys(lib.lib).length);
    const trash = await get('/api/trash');
    check('②c 回收站：能给列表', !!(trash.ok && Array.isArray(trash.items)), trash.items && trash.items.length);
    const backups = await get('/api/backups');
    check('②c 备份：能给列表', !!(backups.ok && Array.isArray(backups.items)), backups.items && backups.items.length);
    const maps = await get(`/api/maps?world=${encodeURIComponent(world.name)}`);
    check('②c 地图：能给列表', !!(maps.ok && Array.isArray(maps.maps)), maps.maps && maps.maps.length);

    /* ③ 说一句 → 助手（假模型）→ SSE 流回来 */
    await ev('window.__lkAgentMock = "手机说的这句收到了"');
    const say = await fetch(`http://127.0.0.1:${REMOTE}/api/say`, {
      method: 'POST',
      headers: { 'x-lk-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '把艾拉的正文补一句：她怕火。' }),
    });
    check('③ /api/say 200', say.status === 200, say.status);
    const events = await readSse(say);
    const kinds = events.map((e) => e.ev);
    check('③ 有 start / done', kinds.includes('start') && kinds.includes('done'), kinds);
    const msg = events.find((e) => e.ev === 'msg');
    check('③ 回话流回来了', !!(msg && String(msg.data.text || '').includes('手机说的这句收到了')), msg && msg.data);

    /* ④ 记忆：第二问要让模型"看得见"上一轮 —— 假引擎拿到的是真实窗口，数一下条数 */
    await ev('window.__lkAgentMock = (msgs) => "历史" + msgs.length');
    const say2 = await fetch(`http://127.0.0.1:${REMOTE}/api/say`, {
      method: 'POST',
      headers: { 'x-lk-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '刚才我说了什么？' }),
    });
    const events2 = await readSse(say2);
    const msg2 = events2.find((e) => e.ev === 'msg');
    const n = Number(String((msg2 && msg2.data.text) || '').replace(/\D+/g, ''));
    check('④ 第二问带着上一轮（同一格会话）', n >= 4, msg2 && msg2.data);

    /* ⑤ 改了什么 + 撤回（第一百七十八轮）：让假模型走一次真实写动作。
       ⚠️ 测试实例的 settings 是全新的 = 默认「每次确认」⇒ 写动作会变成一张提议卡片、不落盘。
       先把它改成「直接执行」再刷新一次，否则这条永远测不到真实写入。 */
    await ev(`(() => {
      const s = JSON.parse(localStorage.getItem('lingkuang-settings') || '{}');
      s.agentScope = 'workspace'; s.agentAsk = 'never';
      localStorage.setItem('lingkuang-settings', JSON.stringify(s));
      return 'ok';
    })()`);
    await ev('location.reload()');
    await sleep(2500);
    for (let i = 0; i < 40; i++) { if (await ev('!!document.querySelector(".tabs")')) break; await sleep(250); }
    await ev('window.__lkAgentMock = JSON.stringify({ tool: "create_entity", args: { name: "手机建的条目", type: "角色" } })');
    const say3 = await fetch(`http://127.0.0.1:${REMOTE}/api/say`, {
      method: 'POST',
      headers: { 'x-lk-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '建一个叫「手机建的条目」的角色' }),
    });
    const events3 = await readSse(say3);
    const card = events3.find((e) => e.ev === 'changes');
    check('⑤ 回了「改了什么」', !!(card && card.data.list && card.data.list.length >= 1), card && card.data.list);
    await sleep(1200);   /* 等落盘：写 .md 走的是异步 IPC，SSE 的 done 只代表这一轮跑完了 */
    const st2 = await (await fetch(`http://127.0.0.1:${REMOTE}/api/state`, { headers: { 'x-lk-token': token } })).json();
    const w2 = (st2.worlds || []).find((w) => w.name === world.name) || st2.worlds[0];
    check('⑤ 条目真的建出来了', !!w2 && w2.entries.some((e) => e.name === '手机建的条目'));

    const undo = await (await fetch(`http://127.0.0.1:${REMOTE}/api/undo`, {
      method: 'POST',
      headers: { 'x-lk-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ id: card && card.data.id }),
    })).json();
    check('⑤ 撤回成功', !!(undo && undo.ok), undo);
    const st3 = await (await fetch(`http://127.0.0.1:${REMOTE}/api/state`, { headers: { 'x-lk-token': token } })).json();
    const w3 = (st3.worlds || []).find((w) => w.name === world.name) || st3.worlds[0];
    check('⑤ 撤回后条目没了', !!w3 && !w3.entries.some((e) => e.name === '手机建的条目'), w3 && w3.entries.length);
  } finally {
    ws.close();
  }
  const bad = results.filter((x) => !x).length;
  console.log(`\n${bad === 0 ? '✓ 全过' : '✗ 有失败'}：${results.length - bad} / ${results.length}`);
  process.exit(bad === 0 ? 0 : 1);
})().catch((e) => { console.error('ERR', e && e.message); process.exit(2); });
