/** 灵框 · 手机端（2026-12-07，第一百七十四／一百七十五轮）
 *
 *  它不是第二份灵框：数据、AI、写盘全在桌面，这边只做两件事 —— **读**和**说**。
 *  所以这一页没有 store、没有撤销、没有文件系统，只有一个 fetch 客户端 + 几块 DOM。
 *
 *  底栏两格（第一百七十五轮）：
 *    · **设定库**：列表 / 关系图两个视图，共用同一份数据（图就是双链连出来的那张网）
 *    · **时间线**：按年份竖着排的卡片流，滚到哪年就看哪年
 *  再加右下角的 AI 悬浮球 —— 说了话由桌面的助手去改，结果流回来。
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
interface State { ok: boolean; generatedAt: number; worlds: World[]; theme?: string }
interface GraphNode { id: string; name: string; kind: string; type?: string; timeline?: string; year?: number; degree: number }
interface Graph { nodes: GraphNode[]; edges: { from: string; to: string }[] }

const TOKEN_KEY = 'lk-token';
const THEME_KEY = 'lk-theme';

/** 主题跟桌面走（桌面「设置 → 外观」选哪套，手机就是哪套）。
 *  拿不到就用上次记下的；一次都没拿到 = 夜读（手机多半在晚上看，深底不刺眼）。 */
function applyTheme(id?: string): void {
  const t = id || (() => { try { return localStorage.getItem(THEME_KEY) || ''; } catch (e) { return ''; } })() || 'night';
  if (t === 'warm') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* 记不住就记不住 */ }
}
applyTheme();
const app = document.getElementById('app') as HTMLElement;

function token(): string {
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) { try { localStorage.setItem(TOKEN_KEY, fromUrl); } catch (e) { /* 无痕模式 */ } }
  return fromUrl || (() => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } })();
}

function api(path: string, init: RequestInit = {}): Promise<Response> {
  const t = token();
  return fetch(path, { ...init, headers: { ...(init.headers || {}), 'x-lk-token': t } });
}

/* ── 未配对 ── */
function renderLogin(): void {
  app.innerHTML = `<div class="login">
    <h1 style="font-size:18px;margin:0">连上灵框</h1>
    <p>在电脑上打开灵框 → 帮助 → 最下面那块「手机」，把配对码抄过来；或者直接用带 <code>?t=</code> 的地址打开。</p>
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

/* ── 状态 ── */
type Tab = 'codex' | 'timeline';
let state: State | null = null;
let activeWorld = 0;
let query = '';
let tab: Tab = 'codex';
let codexView: 'list' | 'graph' = 'list';
let graphCache: { world: string; g: Graph } | null = null;

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function fmtYear(y?: number): string {
  if (y === undefined) return '';
  return y < 0 ? `前 ${-y} 年` : `${y} 年`;
}

function entryMeta(e: Entry): string {
  if (e.kind === 'node') return [fmtYear(e.year), e.timeline].filter(Boolean).join(' · ');
  return e.type || '设定';
}

function worldEntries(): Entry[] { return state?.worlds[activeWorld]?.entries ?? []; }
function worldName(): string { return state?.worlds[activeWorld]?.name ?? ''; }

function filtered(): Entry[] {
  const q = query.toLowerCase();
  const list = q
    ? worldEntries().filter((e) => String(e.name).toLowerCase().includes(q) || String(e.text || '').toLowerCase().includes(q))
    : worldEntries();
  return list.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

/* ── 壳 ── */
function renderShell(): void {
  app.innerHTML = `
    <div class="bar">
      <h1>灵框</h1>
      <select id="w"></select>
      <button class="plain" id="re">刷新</button>
    </div>
    <div id="view" class="view"></div>
    <nav class="tabs">
      <button data-tab="codex">设定库</button>
      <button data-tab="timeline">时间线</button>
    </nav>
    <button class="ball" id="ball">AI</button>
    <div class="chat" id="chat">
      <div class="chat__head"><strong>跟灵框说</strong><button class="plain" id="cx">收起</button></div>
      <div class="msgs" id="msgs"></div>
      <div class="say"><input id="say" placeholder="比如：把艾拉的正文补两句" autocomplete="off" /><button id="send">发</button></div>
    </div>
    <div class="sheet" id="sheet">
      <div class="sheet__head"><h2 id="dt"></h2><button class="plain" id="dback">返回</button></div>
      <div class="sheet__body"><div class="doc__meta" id="dm"></div><div class="doc" id="db"></div></div>
    </div>`;
  (document.getElementById('w') as HTMLSelectElement).addEventListener('change', (e) => {
    activeWorld = Number((e.target as HTMLSelectElement).value) || 0;
    graphCache = null;
    renderView();
  });
  (document.getElementById('re') as HTMLElement).addEventListener('click', () => { void load(true); });
  document.querySelectorAll<HTMLElement>('.tabs button').forEach((b) => {
    b.addEventListener('click', () => {
      tab = (b.dataset.tab as Tab) || 'codex';
      syncTabs();
      renderView();
    });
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
  syncTabs();
}

function syncTabs(): void {
  document.querySelectorAll<HTMLElement>('.tabs button').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.tab === tab);
  });
}

function renderWorlds(): void {
  const sel = document.getElementById('w') as HTMLSelectElement | null;
  if (!sel || !state) return;
  sel.innerHTML = state.worlds.map((w, i) => `<option value="${i}"${i === activeWorld ? ' selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
}

function renderView(): void {
  const box = document.getElementById('view');
  if (!box) return;
  if (tab === 'timeline') renderTimeline(box);
  else renderCodex(box);
}

/* ── 设定库 ── */
function renderCodex(box: HTMLElement): void {
  box.innerHTML = `
    <div class="subbar">
      <input id="q" class="searchbox" placeholder="搜名字或正文" autocomplete="off" value="${escapeHtml(query)}" />
      <button class="plain" id="vw">${codexView === 'list' ? '图' : '列表'}</button>
    </div>
    <div class="fill" id="pane"></div>`;
  const q = document.getElementById('q') as HTMLInputElement;
  q.addEventListener('input', () => {
    query = q.value.trim();
    const pane = document.getElementById('pane');
    if (pane) pane.innerHTML = codexView === 'graph' ? '' : listHtml();
    if (pane && codexView === 'list') bindRows(pane);
  });
  (document.getElementById('vw') as HTMLElement).addEventListener('click', () => {
    codexView = codexView === 'list' ? 'graph' : 'list';
    renderView();
  });
  const pane = document.getElementById('pane') as HTMLElement;
  if (codexView === 'list') {
    pane.innerHTML = listHtml();
    bindRows(pane);
  } else {
    void renderGraph(pane);
  }
}

function listHtml(): string {
  const list = filtered();
  if (!list.length) return `<div class="empty">${query ? '没搜到' : '这个世界还没有条目'}</div>`;
  return list.map((e) => `
    <div class="row" data-id="${escapeHtml(e.id)}">
      <span class="row__name">${escapeHtml(e.name)}</span>
      <span class="row__meta">${escapeHtml(entryMeta(e))}</span>
    </div>`).join('');
}

function bindRows(root: HTMLElement): void {
  const list = filtered();
  root.querySelectorAll<HTMLElement>('.row').forEach((row) => {
    row.addEventListener('click', () => {
      const e = list.find((x) => x.id === row.dataset.id);
      if (e) openDoc(e);
    });
  });
}

/* ── 关系图（双链连出来的那张网）── */
function layout(g: Graph, w: number, h: number): Graph {
  const n = g.nodes.length;
  if (!n) return g;
  const idx = new Map<string, number>();
  g.nodes.forEach((x, i) => idx.set(x.id, i));
  const pos = g.nodes.map((_, i) => ({
    x: w / 2 + Math.cos((i / n) * Math.PI * 2) * Math.min(w, h) * 0.32 + (Math.random() - 0.5) * 8,
    y: h / 2 + Math.sin((i / n) * Math.PI * 2) * Math.min(w, h) * 0.32 + (Math.random() - 0.5) * 8,
    vx: 0,
    vy: 0,
  }));
  const edges = g.edges.map((e) => [idx.get(e.from), idx.get(e.to)]).filter(([a, b]) => a !== undefined && b !== undefined) as [number, number][];
  const rep = 2400;
  for (let step = 0; step < 260; step++) {
    /* 排斥（两两） */
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i].x - pos[j].x;
        let dy = pos[i].y - pos[j].y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
        const f = rep / d2;
        const d = Math.sqrt(d2);
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        pos[i].vx += fx; pos[i].vy += fy;
        pos[j].vx -= fx; pos[j].vy -= fy;
      }
    }
    /* 边上的弹簧 */
    for (const [a, b] of edges) {
      const dx = pos[b].x - pos[a].x;
      const dy = pos[b].y - pos[a].y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const f = (d - Math.min(140, Math.min(w, h) * 0.3)) * 0.012;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      pos[a].vx += fx; pos[a].vy += fy;
      pos[b].vx -= fx; pos[b].vy -= fy;
    }
    /* 向心 + 阻尼 */
    for (const p of pos) {
      p.vx += (w / 2 - p.x) * 0.0016;
      p.vy += (h / 2 - p.y) * 0.0016;
      p.vx *= 0.82; p.vy *= 0.82;
      p.x = Math.max(24, Math.min(w - 24, p.x + p.vx));
      p.y = Math.max(24, Math.min(h - 24, p.y + p.vy));
    }
  }
  g.nodes.forEach((nd, i) => { (nd as GraphNode & { x?: number; y?: number }).x = pos[i].x; (nd as GraphNode & { x?: number; y?: number }).y = pos[i].y; });
  return g;
}

async function renderGraph(pane: HTMLElement): Promise<void> {
  const w = worldName();
  pane.innerHTML = `<div class="empty">正在摆……</div>`;
  let g: Graph;
  if (graphCache && graphCache.world === w) {
    g = graphCache.g;
  } else {
    const res = await api(`/api/graph?world=${encodeURIComponent(w)}`);
    const data = await res.json();
    g = ((data && data.graph) || { nodes: [], edges: [] }) as Graph;
    graphCache = { world: w, g };
  }
  /* 画布高度要扣掉 .fill 给胶囊留的 76px 尾巴，否则图会多出一条能滚动的高度 */
  const W = Math.max(200, pane.clientWidth);
  const H = Math.max(240, pane.clientHeight - 76);
  layout(g, W, H);

  const cv = document.createElement('canvas');
  cv.className = 'graph';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  cv.style.width = W + 'px';
  cv.style.height = H + 'px';
  pane.innerHTML = '';
  pane.appendChild(cv);

  const ctx = cv.getContext('2d') as CanvasRenderingContext2D;
  ctx.scale(dpr, dpr);
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of g.nodes) pos.set(n.id, { x: (n as any).x, y: (n as any).y });

  ctx.strokeStyle = 'rgba(64,96,28,.35)';
  ctx.lineWidth = 1;
  for (const e of g.edges) {
    const a = pos.get(e.from); const b = pos.get(e.to);
    if (!a || !b) continue;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (const n of g.nodes) {
    const p = pos.get(n.id)!;
    const r = n.kind === 'node' ? 4.5 : 5.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = n.kind === 'node' ? '#6f6f66' : '#40601c';
    ctx.fill();
    if (n.degree > 0) { ctx.strokeStyle = '#e4e1d9'; ctx.lineWidth = 1; ctx.stroke(); }
  }
  /* 标签只给有连线的点（孤岛几百个时全标会糊成一团） */
  ctx.font = '11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#3a3a34';
  for (const n of g.nodes) {
    if (!n.degree) continue;
    const p = pos.get(n.id)!;
    ctx.fillText(n.name.length > 8 ? n.name.slice(0, 8) + '…' : n.name, p.x, p.y - 9);
  }

  if (!g.edges.length) {
    const tip = document.createElement('div');
    tip.className = 'graphtip';
    tip.textContent = `这个世界还没有双链（${g.nodes.length} 个孤岛）—— 在电脑的正文里打 [[ 连起来，这里就会长成一张网`;
    pane.appendChild(tip);
  }

  cv.addEventListener('click', (ev) => {
    const r = cv.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    let best: GraphNode | null = null;
    let bestD = 26 * 26;
    for (const n of g.nodes) {
      const p = pos.get(n.id)!;
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) { bestD = d; best = n; }
    }
    if (!best) return;
    const e = worldEntries().find((x2) => x2.id === best!.id);
    if (e) openDoc(e);
  });
}

/* ── 时间线（竖着读，年份尺跟着滚）── */
function renderTimeline(box: HTMLElement): void {
  const nodes = worldEntries().filter((e) => e.kind === 'node');
  if (!nodes.length) {
    box.innerHTML = `<div class="empty">这条世界观还没有事件节点<br/>（在电脑的世界沙盘里建，或者让 AI 建）</div>`;
    return;
  }
  const sorted = nodes.slice().sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
  /* 按年分组：同一年的事件并排读起来最省事 */
  const groups = new Map<number, Entry[]>();
  for (const n of sorted) {
    const y = n.year ?? 0;
    const arr = groups.get(y) || [];
    arr.push(n);
    groups.set(y, arr);
  }
  const years = [...groups.keys()];
  box.innerHTML = `
    <div class="tl">
      <div class="tl__rail">${years.map((y) => `<button class="tl__tick" data-y="${y}">${fmtYear(y)}</button>`).join('')}</div>
      <div class="tl__flow" id="flow">
        ${years.map((y) => `
          <section class="tl__grp" data-y="${y}">
            <h3 class="tl__year">${fmtYear(y)}</h3>
            ${(groups.get(y) || []).map((n) => `
              <article class="tl__card" data-id="${escapeHtml(n.id)}">
                <div class="tl__title">${escapeHtml(n.name)}</div>
                <div class="tl__meta">${escapeHtml([n.timeline, n.type].filter(Boolean).join(' · '))}</div>
              </article>`).join('')}
          </section>`).join('')}
      </div>
    </div>`;
  box.querySelectorAll<HTMLElement>('.tl__card').forEach((card) => {
    card.addEventListener('click', () => {
      const e = nodes.find((x) => x.id === card.dataset.id);
      if (e) openDoc(e);
    });
  });
  box.querySelectorAll<HTMLElement>('.tl__tick').forEach((t) => {
    t.addEventListener('click', () => {
      const target = box.querySelector<HTMLElement>(`.tl__grp[data-y="${t.dataset.y}"]`);
      target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  });
  /* 滚到哪年，左边那列年份就亮哪年。
     ⚠️ 不能"最后进入视野的那个赢"：一屏里往往同时有好几个组可见，那样会亮到屏幕外的那年。
     规则：在**当前可见**的组里取最靠上的一行（`top` 最小），它才是"你正在读的那年"。 */
  const flow = box.querySelector<HTMLElement>('#flow');
  const setActiveYear = (): void => {
    const grps = Array.from(box.querySelectorAll<HTMLElement>('.tl__grp'));
    if (!grps.length) return;
    const flowTop = flow?.getBoundingClientRect().top ?? 0;
    let best: HTMLElement | null = null;
    for (const g of grps) {
      const r = g.getBoundingClientRect();
      if (r.bottom < flowTop + 8) continue;          /* 已经滚过去了 */
      if (!best || r.top < best.getBoundingClientRect().top) best = g;
    }
    if (!best) best = grps[grps.length - 1];
    const y = best.dataset.y;
    const ticks = Array.from(box.querySelectorAll<HTMLElement>('.tl__tick'));
    ticks.forEach((t) => t.classList.toggle('is-on', t.dataset.y === y));
    (ticks.find((t) => t.dataset.y === y) ?? null)?.scrollIntoView({ block: 'nearest' });
  };
  flow?.addEventListener('scroll', setActiveYear, { passive: true });
  setActiveYear();
}

/* ── 阅读 ── */
function openDoc(e: Entry): void {
  (document.getElementById('dt') as HTMLElement).textContent = e.name;
  (document.getElementById('dm') as HTMLElement).textContent = entryMeta(e);
  (document.getElementById('db') as HTMLElement).textContent = (e.text || '').trim() || '（这条还没有正文）';
  (document.getElementById('sheet') as HTMLElement).classList.add('is-on');
}

/* ── 加载 ── */
async function load(force = false): Promise<void> {
  if (!force && state) return;
  const res = await api('/api/state');
  if (res.status === 401) { renderLogin(); return; }
  const data = (await res.json()) as State;
  if (!data || !data.ok) { renderLogin(); return; }
  state = data;
  graphCache = null;
  applyTheme(data.theme);
  if (!document.getElementById('view')) renderShell();
  renderWorlds();
  renderView();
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
  if (ev === 'note') { if (payload.text) pushMsg('is-note', payload.text); return; }
  if (ev === 'msg') { if (ai) ai.textContent = payload.text || ''; else pushMsg('is-ai', payload.text || ''); return; }
  if (ev === 'error') { ai?.remove(); pushMsg('is-err', payload.message || '出错了'); return; }
  if (ev === 'done') { if (ai && !ai.textContent?.trim()) ai.remove(); }
}

/* 进来就拉一次；回到前台再拉一次，别让人看着旧数据改东西 */
void (async () => {
  if (!token()) { renderLogin(); return; }
  try { await load(true); } catch (e) { renderLogin(); }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void load(true);
  });
})();
