/** 灵框 · 手机端（2026-12-07，第一百七十四轮）
 *
 *  它不是第二份灵框：数据、AI、写盘全在桌面，这边只做两件事 —— **读**和**说**。
 *  所以这一页没有 store、没有撤销、没有文件系统，只有一个 fetch 客户端 + 三块 DOM。
 *
 *  三个界面：
 *    · 列表：世界下拉 + 搜索 + 条目列表（节点标年份、实体标类型）
 *    · 阅读：点开一条看正文（`pre-wrap` 原样显示，不做 Markdown 渲染 —— 读的是字，不是排版）
 *    · 对话：右下悬浮球，说了话由桌面的助手去改，结果流回来
 *
 *  ⚠️ token 存在 localStorage：第一次用带 `?t=…` 的地址打开，之后这个地址就能一直用。
 *     换 token（重开灵框那台电脑重装 / 删了 remote.json）= 重新抄一次地址。
 */

interface Entry {
  id: string;
  name: string;
  kind: 'node' | 'entity';
  type?: string;
  timeline?: string;
  year?: number;
  text?: string;
}
interface World { name: string; entries: Entry[] }
interface State { ok: boolean; generatedAt: number; worlds: World[] }

const TOKEN_KEY = 'lk-token';
const app = document.getElementById('app') as HTMLElement;

function token(): string {
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) { try { localStorage.setItem(TOKEN_KEY, fromUrl); } catch (e) { /* 无痕模式 */ } }
  return fromUrl || (() => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } })();
}

function api(path: string, init: RequestInit = {}): Promise<Response> {
  const t = token();
  return fetch(path, {
    ...init,
    headers: { ...(init.headers || {}), 'x-lk-token': t },
  });
}

/* ── 未配对：让用户把 token 抄进来 ── */
function renderLogin(): void {
  app.innerHTML = `<div class="login">
    <h1 style="font-size:18px;margin:0">连上灵框</h1>
    <p>在电脑上打开灵框 → 设置 → 远端访问，把这串配对码抄过来；或者直接用带 <code>?t=</code> 的地址打开。</p>
    <input id="tk" placeholder="配对码" autocapitalize="off" autocomplete="off" />
    <button class="plain" id="go">进去</button>
    <p id="err" style="color:var(--danger)"></p>
  </div>`;
  const go = () => {
    const v = (document.getElementById('tk') as HTMLInputElement).value.trim();
    if (!v) return;
    try { localStorage.setItem(TOKEN_KEY, v); } catch (e) { /* 算了 */ }
    location.href = './';
  };
  document.getElementById('go')?.addEventListener('click', go);
  document.getElementById('tk')?.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') go(); });
}

/* ── 主体 ── */
let state: State | null = null;
let activeWorld = 0;
let query = '';

function fmtYear(y?: number): string {
  if (y === undefined) return '';
  return y < 0 ? `前 ${-y} 年` : `${y} 年`;
}

function entryMeta(e: Entry): string {
  if (e.kind === 'node') return [fmtYear(e.year), e.timeline].filter(Boolean).join(' · ');
  return e.type || '设定';
}

function renderShell(): void {
  app.innerHTML = `
    <div class="bar">
      <h1>灵框</h1>
      <select id="w"></select>
      <button class="plain" id="re">刷新</button>
    </div>
    <div class="search"><input id="q" placeholder="搜名字或正文" autocomplete="off" /></div>
    <div class="list" id="list"></div>
    <button class="ball" id="ball">AI</button>
    <div class="chat" id="chat">
      <div class="chat__head"><strong>跟灵框说</strong><button class="plain" id="cx">收起</button></div>
      <div class="msgs" id="msgs"></div>
      <div class="say"><input id="say" placeholder="比如：把艾拉的正文补两句" autocomplete="off" /><button id="send">发</button></div>
    </div>
    <div class="sheet" id="sheet">
      <div class="sheet__head"><h2 id="dt"></h2><button class="plain" id="dback">返回</button></div>
      <div class="sheet__body"><div class="doc__meta" id="dm"></div><div class="doc" id="db"></div></div>
    </div>
  `;
  (document.getElementById('w') as HTMLSelectElement).addEventListener('change', (e) => {
    activeWorld = Number((e.target as HTMLSelectElement).value) || 0;
    renderList();
  });
  (document.getElementById('re') as HTMLElement).addEventListener('click', () => { void load(true); });
  (document.getElementById('q') as HTMLInputElement).addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value.trim();
    renderList();
  });
  (document.getElementById('dback') as HTMLElement).addEventListener('click', () => {
    (document.getElementById('sheet') as HTMLElement).classList.remove('is-on');
  });
  (document.getElementById('ball') as HTMLElement).addEventListener('click', () => {
    (document.getElementById('chat') as HTMLElement).classList.add('is-on');
    (document.getElementById('say') as HTMLInputElement).focus();
  });
  (document.getElementById('cx') as HTMLElement).addEventListener('click', () => {
    (document.getElementById('chat') as HTMLElement).classList.remove('is-on');
  });
  const send = () => { void say(); };
  (document.getElementById('send') as HTMLElement).addEventListener('click', send);
  (document.getElementById('say') as HTMLInputElement).addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') send();
  });
}

function renderWorlds(): void {
  const sel = document.getElementById('w') as HTMLSelectElement | null;
  if (!sel || !state) return;
  sel.innerHTML = state.worlds.map((w, i) => `<option value="${i}"${i === activeWorld ? ' selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function currentEntries(): Entry[] {
  const w = state?.worlds[activeWorld];
  if (!w) return [];
  const q = query.toLowerCase();
  const list = q
    ? w.entries.filter((e) => String(e.name).toLowerCase().includes(q) || String(e.text || '').toLowerCase().includes(q))
    : w.entries;
  /* 读的时候"先看事件再看设定"没必要，按名字排就够 —— 手机上找东西靠搜，不靠顺序 */
  return list.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

function renderList(): void {
  const box = document.getElementById('list');
  if (!box || !state) return;
  const list = currentEntries();
  if (!list.length) {
    box.innerHTML = `<div class="empty">${query ? '没搜到' : '这个世界还没有条目'}</div>`;
    return;
  }
  box.innerHTML = list.map((e) => `
    <div class="row" data-id="${escapeHtml(e.id)}">
      <span class="row__name">${escapeHtml(e.name)}</span>
      <span class="row__meta">${escapeHtml(entryMeta(e))}</span>
    </div>`).join('');
  box.querySelectorAll<HTMLElement>('.row').forEach((row) => {
    row.addEventListener('click', () => {
      const e = list.find((x) => x.id === row.dataset.id);
      if (e) openDoc(e);
    });
  });
}

function openDoc(e: Entry): void {
  (document.getElementById('dt') as HTMLElement).textContent = e.name;
  (document.getElementById('dm') as HTMLElement).textContent = entryMeta(e);
  (document.getElementById('db') as HTMLElement).textContent = (e.text || '').trim() || '（这条还没有正文）';
  (document.getElementById('sheet') as HTMLElement).classList.add('is-on');
}

async function load(force = false): Promise<void> {
  if (!force && state) return;
  const res = await api('/api/state');
  if (res.status === 401) { renderLogin(); return; }
  const data = (await res.json()) as State;
  if (!data || !data.ok) { renderLogin(); return; }
  state = data;
  if (!document.getElementById('list')) renderShell();
  renderWorlds();
  renderList();
}

/* ── 对话（SSE）── */
let busy = false;

function pushMsg(cls: string, text: string): HTMLElement | null {
  const box = document.getElementById('msgs');
  if (!box) return null;
  const el = document.createElement('div');
  el.className = 'msg ' + cls;
  el.textContent = text;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  return el;
}

async function say(): Promise<void> {
  const input = document.getElementById('say') as HTMLInputElement | null;
  const btn = document.getElementById('send') as HTMLButtonElement | null;
  const text = (input?.value || '').trim();
  if (!text || busy) return;
  if (input) input.value = '';
  pushMsg('is-user', text);
  busy = true;
  if (btn) btn.disabled = true;
  const ai = pushMsg('is-ai', '…');
  try {
    const res = await api('/api/say', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok || !res.body) { pushMsg('is-err', '连不上：' + res.status); ai?.remove(); return; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      /* SSE：事件之间有空的换行分隔；只认 event + data 两行 */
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
        onEvent(ev, data, ai);
        cut = buf.indexOf('\n\n');
      }
    }
  } catch (err) {
    pushMsg('is-err', '出错：' + (err instanceof Error ? err.message : String(err)));
    ai?.remove();
  } finally {
    busy = false;
    if (btn) btn.disabled = false;
  }
}

function onEvent(ev: string, data: string, ai: HTMLElement | null): void {
  let payload: any = {};
  try { payload = JSON.parse(data || '{}'); } catch (e) { return; }
  if (ev === 'note') {
    if (payload.text) pushMsg('is-note', payload.text);
    return;
  }
  if (ev === 'msg') {
    if (ai) { ai.textContent = payload.text || ''; } else pushMsg('is-ai', payload.text || '');
    return;
  }
  if (ev === 'error') {
    ai?.remove();
    pushMsg('is-err', payload.message || '出错了');
    return;
  }
  if (ev === 'done') {
    if (ai && !ai.textContent?.trim()) ai.remove();
    return;
  }
}

/* 进来就拉一次；回到前台（切回浏览器）再拉一次，别让人看着旧数据改东西 */
void (async () => {
  if (!token()) { renderLogin(); return; }
  try { await load(true); } catch (e) { renderLogin(); }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void load(true);
  });
})();
