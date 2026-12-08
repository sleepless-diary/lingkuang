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

import MarkdownIt from 'markdown-it';
import { parseVault, type LocalFile } from './mobile/vault-parse';
import { forceSimulation, forceLink, forceManyBody, forceCollide, forceCenter } from 'd3-force';

/** 正文渲染器。复用灵框桌面那份依赖（package.json 里已有 markdown-it），不另引库。 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

/* ── 数据来源（离线版第一块，2026-12-07）──
   默认还是 http（读桌面那份索引）。带 `?src=local` 或上次选过 → 走本地：
   用户在浏览器里选一次 vault 文件夹，这边把 md 文本收进来，用 parseVault 现算 State。
   ⚠️ 只是**先让解析路径能跑通**；真到 Capacitor 里会换成 Filesystem API，
      拿到的东西还是同一种 {path, text}，上层一行不改。 */
const SRC_KEY = 'lk-src';
let localFiles: LocalFile[] | null = null;

function wantLocal(): boolean {
  try {
    if (new URLSearchParams(location.search).get('src') === 'local') { localStorage.setItem(SRC_KEY, 'local'); return true; }
    return localStorage.getItem(SRC_KEY) === 'local';
  } catch (e) { return false; }
}

interface Entry {
  id: string;
  name: string;
  kind: 'node' | 'entity';
  type?: string;
  timeline?: string;
  year?: number;
  text?: string;
  /** vault 里的相对路径（`<世界>/_设定/<分类>/<文件名>.md`）—— 第一百八十二轮加，分层要用 */
  path?: string;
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

/* ── AI 设置（第一百九十六轮）──
   手机离线跑 AI 要自己有一份配置（电脑不在的时候没人替它转发）。
   存在 localStorage：供应商 / Base URL / Key / 模型名。现在先只存，真正直连等下一步接。 */
interface AiCfg { provider: string; baseUrl: string; apiKey: string; model: string }

const CFG_KEY = 'lk-ai-cfg';
const PRESETS: Record<string, { baseUrl: string; model: string }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
  siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  custom: { baseUrl: '', model: '' },
};

function loadCfg(): AiCfg {
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (raw) return { provider: 'deepseek', baseUrl: '', apiKey: '', model: '', ...JSON.parse(raw) } as AiCfg;
  } catch (e) { /* 坏了就用默认 */ }
  return { provider: 'deepseek', baseUrl: PRESETS.deepseek.baseUrl, apiKey: '', model: PRESETS.deepseek.model };
}

function saveCfg(c: AiCfg): void {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (e) { /* 无痕模式存不下 */ }
}

/** 设置面板：填完当场存，不走 AI、不改库 */
function openCfg(): void {
  const pk = document.getElementById('cfg');
  if (!pk) return;
  const c = loadCfg();
  pk.innerHTML = `
    <div class="sheet__head"><h2>AI 设置</h2><button class="plain" id="cfclose">关闭</button></div>
    <div class="sheet__body">
      <div class="cfgrow">
        <label class="cfglab">供应商</label>
        <div class="bar-picker cfgin" id="cfprov"></div>
      </div>
      <div class="cfgrow">
        <label class="cfglab">Base URL</label>
        <input id="cfbase" class="cfgin" value="${escapeHtml(c.baseUrl)}" placeholder="https://api.deepseek.com/v1" autocapitalize="off" />
      </div>
      <div class="cfgrow">
        <label class="cfglab">API Key</label>
        <input id="cfkey" class="cfgin" type="password" value="${escapeHtml(c.apiKey)}" placeholder="sk-…" autocapitalize="off" />
      </div>
      <div class="cfgrow">
        <label class="cfglab">模型</label>
        <div class="bar-picker cfgin" id="cfmodel"></div>
        <button class="plain cfgmini" id="cfreload">重新获取列表</button>
      </div>
      <div class="cfgrow">
        <label class="cfglab">用谁的 AI</label>
        <div class="bar-picker cfgin" id="cfwhere"></div>
      </div>
      <p class="cfghint">只存在这台设备上，不会同步到别处。拍照/换设备要重填。</p>
      <button class="plain cfgbtn" id="cfsave">保存</button>
      <p class="cfghint" id="cfmsg"></p>
    </div>`;
  pk.classList.add('is-on');
  const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  /* 当前选中的模型（picker 是自绘的，得自己拿住这个值） */
  let curModel = c.model || '';
  /** 用 Key 去拉模型列表（OpenAI 兼容的 GET /models）。回来之前先放当前值。 */
  const fillModels = (list: string[], keep: string) => {
    const host = q<HTMLElement>('cfmodel');
    const all = keep && !list.includes(keep) ? [keep, ...list] : list;
    curModel = keep || all[0] || '';
    if (!all.length) {
      host.innerHTML = '<div class="col-picker"><span style="opacity:.5">先填 Key 再获取</span><span class="col-picker__caret">▾</span></div>';
      return;
    }
    mountPicker(host, all.map((m) => ({ value: m, label: m })), curModel, (v) => { curModel = v; });
  };
  fillModels(c.model ? [c.model] : [], c.model);

  const provNames = Object.keys(PRESETS);
  mountPicker(
    q<HTMLElement>('cfprov'),
    provNames.map((k) => ({ value: k, label: k })),
    c.provider || provNames[0],
    (v) => {
      const p = PRESETS[v];
      if (p && p.baseUrl) {
        q<HTMLInputElement>('cfbase').value = p.baseUrl;
        fillModels(p.model ? [p.model] : [], p.model);
        void fetchModels();      /* 换了供应商顺手拉一次 */
      }
    },
  );

  /* 「用谁的 AI」：默认手机自己的；选电脑才转给桌面（那套能改库） */
  const where = (() => {
    try { return localStorage.getItem('lk-ai-where') === 'desk' ? 'desk' : 'phone'; } catch (e) { return 'phone'; }
  })();
  mountPicker(
    q<HTMLElement>('cfwhere'),
    [
      { value: 'phone', label: '手机自己的（推荐）' },
      { value: 'desk', label: '电脑的（能改库）' },
    ],
    where,
    (v) => {
      try { localStorage.setItem('lk-ai-where', v); } catch (e) { /* 无痕 */ }
    },
  );

  const fetchModels = async () => {
    const base = q<HTMLInputElement>('cfbase').value.trim().replace(/\/+$/, '');
    const key = q<HTMLInputElement>('cfkey').value.trim();
    const msg = q<HTMLElement>('cfmsg');
    if (!base || !key) { msg.textContent = '先填 Base URL 和 Key'; return; }
    msg.textContent = '正在拉模型列表……';
    try {
      const res = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } });
      if (!res.ok) { msg.textContent = `拉不到（HTTP ${res.status}）—— 有的服务不开放这个接口`; return; }
      const j = (await res.json()) as { data?: { id?: string }[] };
      const list = (j.data || []).map((x) => String(x.id || '')).filter(Boolean).sort();
      if (!list.length) { msg.textContent = '接口回来了但没有模型'; return; }
      fillModels(list, curModel || list[0]);
      msg.textContent = `拉到 ${list.length} 个模型`;
    } catch (e) {
      /* 浏览器直连多半是 CORS 挡的；套进 Capacitor 壳走原生 HTTP 就没这问题 */
      msg.textContent = '拉不到：浏览器跨域被挡（套壳后用原生请求就正常）';
    }
  };

  q<HTMLElement>('cfclose').onclick = () => pk.classList.remove('is-on');
  q<HTMLButtonElement>('cfreload').onclick = () => { void fetchModels(); };
  /* 填完 Key 一失焦就自动拉一次 */
  q<HTMLInputElement>('cfkey').onchange = () => { void fetchModels(); };
  q<HTMLElement>('cfsave').onclick = () => {
    const next: AiCfg = {
      provider: q<HTMLSelectElement>('cfprov').value,
      baseUrl: q<HTMLInputElement>('cfbase').value.trim(),
      apiKey: q<HTMLInputElement>('cfkey').value.trim(),
      model: curModel,
    };
    saveCfg(next);
    q<HTMLElement>('cfmsg').textContent = '存好了（' + (next.model || '没选模型') + '）';
  };
}

/* ── 手机会话（第二百零一轮）──
   手机有一份**自己的**会话列表和历史，存在本机，跟电脑那套完全分开。
   电脑的会话只在这台手机能连上电脑时才列出来，并且带「电脑」标注 —— 那是别人的东西，别混。
   发给电脑跑的时候，把手机这份最近几轮拼进正文（`【之前聊过】`），
   这样电脑那边不用维护一份"手机的历史"，也不会把两边串起来。 */
interface MsSession { id: string; name: string; count: number }
const MS_KEY = 'lk-m-sessions';
const MS_HIST = 'lk-m-hist';
const MS_KEEP = 8;          /* 每格会话留最近几条，别把 localStorage 塞爆 */

function msList(): MsSession[] {
  try {
    const a = JSON.parse(localStorage.getItem(MS_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}
function msSaveList(list: MsSession[]): void {
  try { localStorage.setItem(MS_KEY, JSON.stringify(list)); } catch (e) { /* 无痕 */ }
}
function msHist(): Record<string, { role: string; content: string }[]> {
  try {
    const o = JSON.parse(localStorage.getItem(MS_HIST) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
}
function msHistPush(id: string, role: 'user' | 'assistant', content: string): void {
  if (!id) return;
  const all = msHist();
  const arr = all[id] || [];
  arr.push({ role, content: content.slice(0, 4000) });
  all[id] = arr.slice(-MS_KEEP * 2);
  try { localStorage.setItem(MS_HIST, JSON.stringify(all)); } catch (e) { /* 满了就算了 */ }
  const list = msList();
  const hit = list.find((x) => x.id === id);
  if (hit) { hit.count = (all[id] || []).length; msSaveList(list); }
}
function msNew(name: string): MsSession {
  const s: MsSession = { id: 'm-' + Date.now().toString(36), name, count: 0 };
  const list = msList();
  list.unshift(s);
  msSaveList(list);
  return s;
}
function msRename(id: string, name: string): void {
  const list = msList();
  const hit = list.find((x) => x.id === id);
  if (hit) { hit.name = name; msSaveList(list); }
}

/** 这是不是手机自己的会话（电脑那边的 id 不长这样） */
function isMsId(id: string): boolean { return !!id && id.startsWith('m-'); }

/* 守卫用：把解析器挂出来，方便在真浏览器里拿真 vault 跑一遍（`tools/e2e/vault-parse.cjs`）。
   ⚠️ 只在 window 上，不参与任何业务路径。 */
(window as unknown as { __lkParseVault?: typeof parseVault }).__lkParseVault = parseVault;
/** 同上，给「AI 回复渲染」的守卫用 */
(window as unknown as { __lkRenderAi?: (t: string) => string }).__lkRenderAi = (t: string) => renderAi(t);

/* ── 未配对 ── */
function renderLogin(): void {
  app.innerHTML = `<div class="login">
    <h1 style="font-size:18px;margin:0">连上灵框</h1>
    <p>在电脑上打开灵框 → 帮助 → 最下面那块「手机」，把配对码抄过来；或者直接用带 <code>?t=</code> 的地址打开。</p>
    <input id="tk" placeholder="配对码" autocapitalize="off" autocomplete="off" />
    <button class="plain" id="go">进去</button>
    <p id="err" style="color:var(--danger)"></p>
    <hr style="border:none;border-top:1px solid var(--border);margin:6px 0" />
    <p>或者不进电脑，直接离线打开一份 vault：</p>
    <button class="plain" id="offline">选择 vault 文件夹</button>
  </div>`;
  const go = () => {
    const v = (document.getElementById('tk') as HTMLInputElement).value.trim();
    if (!v) return;
    try { localStorage.setItem(TOKEN_KEY, v); } catch (e) { /* 算了 */ }
    location.href = './';
  };
  document.getElementById('go')?.addEventListener('click', go);
  document.getElementById('tk')?.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') go(); });
  document.getElementById('offline')?.addEventListener('click', () => { void pickVault(); });
}

/* ── 本地 vault（离线模式）── */
function pickVault(): Promise<void> {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    /* webkitdirectory 是 Chromium 的非标准属性，桌面浏览器能用；
       进了 Capacitor 之后这一段会换成 Filesystem API 递归读，返回的还是同一种文件列表 */
    inp.setAttribute('webkitdirectory', '');
    inp.setAttribute('directory', '');
    inp.multiple = true;
    inp.addEventListener('change', async () => {
      const list = Array.from(inp.files || []);
      if (!list.length) { resolve(); return; }
      const files: LocalFile[] = [];
      for (const f of list) {
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
        /* 去掉用户选的那层文件夹名，只留 vault 内相对路径 */
        const path = rel.split('/').slice(1).join('/') || f.name;
        if (!path.toLowerCase().endsWith('.md')) continue;
        try { files.push({ path, text: await f.text() }); } catch (e) { /* 读不了就跳过 */ }
      }
      localFiles = files;
      try { localStorage.setItem(SRC_KEY, 'local'); } catch (e) { /* 算了 */ }
      await load(true);
      resolve();
    });
    inp.click();
  });
}

/* ── 状态 ── */
type Tab = 'codex' | 'timeline' | 'map' | 'lab';
let state: State | null = null;
let activeWorld = 0;
let query = '';
let tab: Tab = 'codex';
let codexView: 'list' | 'graph' = 'list';
/** 设定库当前所在文件夹（相对世界根，'' = 根）。第一百八十二轮：列表不再是全平铺 */
let folder = '';
let graphCache: { world: string; g: Graph } | null = null;
/** 时间线页选的是哪条轴（第二百二十七轮）。空 = 全部 */
let pickTimeline = '';
/** 时间线页自己选的世界（第二百二十九轮）。空 = 全部世界合起来。
    它**独立于设定库的 folder** —— 在时间线页切世界不该把设定库的浏览位置也带跑。 */
let tlWorld = '';
/** 这一轮是不是没连上电脑（界面要提示「只在问答，没有数据」） */
let disconnectNote = false;
/** 这一问落在哪一格会话（空 = 主会话）。手机记自己选的，桌面那边按 id 跑 */
let sessionId = (() => { try { return localStorage.getItem('lk-session') || ''; } catch (e) { return ''; } })();
let sessionName = sessionId ? '会话' : '主会话';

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

function worldEntries(): Entry[] {
  /* 跟着「当前看的世界」走（面包屑那一级）；根层没进世界时把全库合起来，
     否则时间线/地图在根层永远是空的（第二百二十八轮 —— 用户在根层看时间线看到"没有事件"）。 */
  const n = codexWorld();
  if (!n) return (state?.worlds ?? []).flatMap((w) => w.entries);
  return state?.worlds.find((w) => w.name === n)?.entries ?? [];
}
function worldName(): string { return state?.worlds[activeWorld]?.name ?? ''; }

/* ── 设定库的层级（第一百八十三轮：世界 = 面包屑第一级，不再用下拉框）──
   folder 形如 `第一世界` 或 `第一世界/角色`；'' = 世界列表层（还没进任何一个世界）。 */
function codexWorld(): string { return folder.split('/')[0] || ''; }
/** folder 里「世界之后」的那段 */
function subPath(): string { const p = folder.split('/'); p.shift(); return p.join('/'); }
function codexEntries(): Entry[] {
  const n = codexWorld();
  if (!n) return [];
  return state?.worlds.find((w) => w.name === n)?.entries ?? [];
}
function worldNames(): string[] { return (state?.worlds ?? []).map((w) => w.name); }
function countWorld(name: string): number {
  return state?.worlds.find((w) => w.name === name)?.entries.length ?? 0;
}

/** 条目所在文件夹（相对世界根）。
 *  path 长这样：`<世界>/_设定/<分类>/<文件名>.md` —— 去掉世界名和文件名，
 *  再去掉 `_设定` 这层容器（它只是「设定库」的标记，不是真分类），剩下就是给人看的层级。
 *  例：`第一世界/_设定/角色/星言.md` → `角色`；`第一世界/主线/事件/x.md` → `主线/事件`。 */
function dirOf(e: Entry): string {
  const parts = String(e.path || '').split('/');
  if (parts.length < 2) return '';
  parts.pop();                       /* 文件名 */
  parts.shift();                     /* 世界名 */
  if (parts[0] === '_设定') parts.shift();
  return parts.join('/');
}

/** 当前层的直接子文件夹名（去重；排序交给 listHtml 混排时统一做） */
function subFolders(): string[] {
  const cur = subPath();
  const pre = cur ? cur + '/' : '';
  const set = new Set<string>();
  for (const e of codexEntries()) {
    const d = dirOf(e);
    if (d === cur) continue;
    if (cur && !d.startsWith(pre)) continue;
    const rest = cur ? d.slice(pre.length) : d;
    if (!rest) continue;
    set.add(rest.split('/')[0]);
  }
  return [...set];
}

/** 当前层的直接条目 */
function entriesHere(): Entry[] {
  const cur = subPath();
  return codexEntries().filter((e) => dirOf(e) === cur);
}

function filtered(): Entry[] {
  const q = query.toLowerCase();
  /* 搜的时候跨文件搜；在根层（还没进世界）就跨**所有世界**搜，否则根层搜索永远是空的 */
  const pool = q
    ? (codexWorld() ? codexEntries() : (state?.worlds ?? []).flatMap((w) => w.entries))
    : entriesHere();
  const list = q
    ? pool.filter((e) => String(e.name).toLowerCase().includes(q) || String(e.text || '').toLowerCase().includes(q))
    : pool;
  return list.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

/** 面包屑：灵框 > 世界 > 子目录…（点哪层回哪层；「灵框」= 世界列表） */
function crumbsHtml(): string {
  if (query) return `<div class="crumbs"><span class="crumb is-cur">搜索「${escapeHtml(query)}」</span></div>`;
  const parts = folder ? folder.split('/') : [];
  const items = [`<button class="crumb${parts.length ? '' : ' is-cur'}" data-folder="">灵框</button>`];
  parts.forEach((p, i) => {
    const path = parts.slice(0, i + 1).join('/');
    const cur = i === parts.length - 1 ? ' is-cur' : '';
    items.push(`<button class="crumb${cur}" data-folder="${escapeHtml(path)}">${escapeHtml(p)}</button>`);
  });
  return `<div class="crumbs">${items.join('<span class="crumb__sep">/</span>')}</div>`;
}

/* ── 壳 ── */
function renderShell(): void {
  app.innerHTML = `
    <div class="bar">
      <h1>灵框</h1>
      <input id="q" class="searchbox codex-only" placeholder="搜名字或正文" autocomplete="off" value="${escapeHtml(query)}" />
      <button class="plain codex-only" id="vw">${codexView === 'list' ? '图' : '列表'}</button>
      <div class="bar-picker other-only" id="w"></div>
      <div class="bar-picker map-only" id="lw"></div>
      <button class="plain map-only" id="vec" aria-label="矢量层">矢量</button>
      <button class="plain" id="gear" aria-label="设置" style="display:none">
        <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v0a1.7 1.7 0 0 0 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z"/></svg>
      </button>
    </div>
    <div id="view" class="view"></div>
    <nav class="tabs">
      <button data-tab="codex">设定库</button>
      <button data-tab="timeline">时间线</button>
      <button data-tab="map">地图</button>
      <button data-tab="lab">实验室</button>
    </nav>
    <button class="ball" id="ball">AI</button>
    <div class="cmask" id="cmask"></div>
    <div class="chat" id="chat">
      <div class="chat__grip" id="grip"></div>
      <div class="chat__head"><strong id="sname" class="sname">跟灵框说</strong><button class="plain" id="cx">收起</button></div>
      <div class="msgs" id="msgs"></div>
      <div class="say">
        <input id="say" autocomplete="off" />
        <button id="send">发</button>
      </div>
      <div class="smask" id="smask"></div>
      <div class="sdrawer" id="sdrawer">
        <div class="sdrawer__head">
          <strong>会话</strong>
          <button class="plain" id="sdnew">＋ 新会话</button>
          <button class="plain" id="sdclose">关闭</button>
        </div>
        <div class="sdrawer__body" id="sdpane"></div>
      </div>
    </div>
    <div class="sheet" id="sheet">
      <div class="sheet__head"><h2 id="dt"></h2><button class="plain" id="dback">返回</button></div>
      <div class="sheet__body"><div class="doc__meta" id="dm"></div><div class="doc" id="db"></div></div>
    </div>
    <div class="sheet" id="cfg"></div>`;
  /* 设定库页没有下拉框（世界走面包屑）；时间线页的下拉选的是**时间线**，其余三格选世界 */
  /* 刷新按钮已去掉（第一百八十五轮）：进页面会自动拉一次，需要时下拉或重开 */
  document.querySelectorAll<HTMLElement>('.tabs button').forEach((b) => {
    b.addEventListener('click', () => {
      tab = (b.dataset.tab as Tab) || 'codex';
      /* 切页面就等于「我不看这个文件了」—— 顺手关掉，不然新页面被 sheet 盖着看不见（第二百零九轮） */
      (document.getElementById('sheet') as HTMLElement)?.classList.remove('is-on');
      curDoc = null;
      docStack = [];
      syncTabs();
      renderView();
    });
  });
  (document.getElementById('dback') as HTMLElement).addEventListener('click', () => { docUp(); });
  (document.getElementById('gear') as HTMLElement).addEventListener('click', () => { openCfg(); });
  (document.getElementById('ball') as HTMLElement).addEventListener('click', () => { openChat(); });
  (document.getElementById('cx') as HTMLElement).addEventListener('click', () => { closeChat(); });
  (document.getElementById('cmask') as HTMLElement).addEventListener('click', () => { closeChat(); });
  bindChatGrip();
  /* 引用按钮已去掉（第一百九十四轮）：发消息时自动带「我在看什么」，不用手动挑 */
  (document.getElementById('sname') as HTMLElement).addEventListener('click', () => { openSessDrawer(); });
  document.getElementById('msgs')?.addEventListener('click', (ev) => {
    const w = (ev.target as HTMLElement).closest<HTMLElement>('.wl');
    if (!w) return;
    const e = worldEntries().find((x) => x.name === w.dataset.n);
    if (e) openDoc(e);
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
  /* 顶栏两套控件按语义切换：设定库要搜索框，其余三格要世界下拉 */
  const isCodex = tab === 'codex';
  document.querySelectorAll<HTMLElement>('.codex-only').forEach((el) => { el.style.display = isCodex ? '' : 'none'; });
  document.querySelectorAll<HTMLElement>('.other-only').forEach((el) => { el.style.display = isCodex ? 'none' : ''; });
  const vw = document.getElementById('vw');
  if (vw) vw.textContent = codexView === 'list' ? '图' : '列表';
  /* 顶栏下拉：设定库/地图/实验室 = 选**世界**；时间线页 = 选**时间线**（一条轴一个世界）
     （第二百二十五／二十七轮） */
  const sel = document.getElementById('w') as HTMLSelectElement | null;
  /* 顶栏三套控件：设定库=搜索框；时间线=世界·时间线；地图=图层+矢量开关；其余=世界 */
  if (sel) sel.style.display = tab === 'timeline' ? '' : 'none';
  const lw = document.getElementById('lw');
  if (lw) lw.style.display = tab === 'map' ? '' : 'none';
  const vec = document.getElementById('vec');
  if (vec) vec.style.display = tab === 'map' ? '' : 'none';
  if (sel && state) {
    if (tab === 'timeline') {
      /* 时间线的下拉是「世界 · 时间线」的组合（第二百二十九轮）：
         一条时间线属于某个世界，所以选的就是某一根轴 —— 也就能跨世界切。 */
      const opts: { val: string; label: string }[] = [{ val: '|', label: '全部世界' }];
      for (const wn of worldsWithEvents()) {
        const ents = state.worlds.find((w) => w.name === wn)?.entries ?? [];
        const tls: string[] = [];
        for (const e of ents) {
          if (e.kind !== 'node' || !e.timeline) continue;
          if (!tls.includes(e.timeline)) tls.push(e.timeline);
        }
        if (!tls.length) continue;
        for (const t of tls) {
          opts.push({ val: `${wn}|${t}`, label: `${wn} · ${t}` });
        }
      }
      /* 当前选中项：两个都空 = 第一次进来 ⇒ **自动落到第一条时间线**，别停在「全部世界」 */
      if (!tlWorld && !pickTimeline && opts.length > 1) {
        const first = opts[1].val.split('|');
        tlWorld = first[0];
        pickTimeline = first[1] || '';
      }
      const curVal = tlWorld && pickTimeline ? `${tlWorld}|${pickTimeline}` : '|';
      const has = opts.some((o) => o.val === curVal);
      const shown = has ? curVal : opts.length > 1 ? opts[1].val : '|';
      if (!has && shown !== '|') {
        const [w, t] = shown.split('|');
        tlWorld = w;
        pickTimeline = t;
      }
      mountPicker(sel as unknown as HTMLElement, opts.map((o) => ({ value: o.val, label: o.label })), shown, (v) => {
        const [w, t] = v.split('|');
        tlWorld = w || '';
        pickTimeline = t || '';
        renderView();
      });
    } else {
      /* 非时间线/地图页：这个世界下拉也走浮层 */
      const cur = codexWorld();
      const idx = state.worlds.findIndex((x) => x.name === cur);
      mountPicker(sel as unknown as HTMLElement,
        state.worlds.map((w, i) => ({ value: String(i), label: w.name })),
        idx >= 0 ? String(idx) : '0',
        (v) => { activeWorld = Number(v) || 0; graphCache = null; folder = ''; query = ''; renderView(); });
    }
  }
}

/** 有事件的世界（时间线页的下拉只列这些，别把空世界也塞进来） */
function worldsWithEvents(): string[] {
  return (state?.worlds ?? [])
    .filter((w) => w.entries.some((e) => e.kind === 'node'))
    .map((w) => w.name);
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
  else if (tab === 'map') void renderMap(box);
  else if (tab === 'lab') renderLab(box);
  else renderCodex(box);
}

/* ── 世界地图（第一百七十七轮）：区域 / 开放线 / 标记照原数据画一遍 ──
   地形是**程序化现算**的（几百字节参数，桌面现算现画），手机不复算 ⇒ 底图上没有纹理，
   但区域轮廓、河流、地点标记都是真的。点标记能跳到对应的设定（有 entityId 的话）。 */
export interface MapRegion { id: string; name: string; path: string; fill?: string; rule?: string }
export interface MapMarker { id: string; x: number; y: number; label: string; entityId?: string }
export interface MapLine { id: string; kind: string; points: [number, number][]; color?: string }


/** 世界地图的可用图层（第二百三十轮）。
 *  图是 `F:\Projects\world-map` 那个项目（veros 海洋 GCM）出的；
 *  2048px 缩略版已拷进 `public/worldmap/`，构建时 vite 会拷到 `app-dist/`，手机走相对路径就拿得到。
 *  ⭐ 这是「把 B（world-map 的图层）整合进 A（灵框地图页）」的第一步：先能看。
 *     之后再把 regions / markers / paths 叠上去，以及多层叠加。 */
const MAP_LAYERS: { tag: string; label: string }[] = [
  /* 只留这两张（用户 2026-12-08 定）：都是无字 4096，且**不带区界**。
     温度/降水/气候带/海底/水系那几张渲出来有些陆地被当成海，先撤下 ——
     数据文件（layer-*.jpg）留在 public/worldmap/ 里没删，以后要用改这里加回来就行。 */
  { tag: 'base', label: '地形' },
  { tag: 'v20-regions', label: '区域' },
];



/* ── 通用浮层选择器（第二百六十三轮）──
   时间线的「世界·时间线」和地图的「图层」都换成这个，样式跟配色那个风格下拉一致，
   不用浏览器原生 <select>。 */
function mountPicker(
  host: HTMLElement,
  items: { value: string; label: string }[],
  current: string,
  onPick: (v: string) => void,
): void {
  host.innerHTML = '';
  const cur = items.find((x) => x.value === current);
  const btn = document.createElement('button');
  btn.className = 'plain col-picker';
  btn.innerHTML = `${escapeHtml(cur ? cur.label : (items[0]?.label || '—'))}<span class="col-picker__caret">▾</span>`;
  host.appendChild(btn);

  const close = (): void => { host.querySelector('.col-list')?.remove(); };
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (host.querySelector('.col-list')) { close(); return; }
    const list = document.createElement('div');
    list.className = 'col-list';
    list.innerHTML = items
      .map((x) => `<button class="col-list__item${x.value === current ? ' is-on' : ''}" data-v="${escapeHtml(x.value)}">${escapeHtml(x.label)}</button>`)
      .join('');
    host.appendChild(list);
    list.querySelectorAll<HTMLElement>('[data-v]').forEach((b) => {
      b.addEventListener('click', (e2) => {
        e2.stopPropagation();
        close();
        onPick(b.dataset.v || '');
      });
    });
  });
  /* 点别处收起 */
  setTimeout(() => {
    const off = (ev: MouseEvent): void => {
      if (!(ev.target as HTMLElement).closest('.col-picker-wrap') && !(ev.target as HTMLElement).closest('.bar-picker')) {
        close();
        document.removeEventListener('click', off);
      }
    };
    document.addEventListener('click', off);
  }, 0);
}

/** 图层 → 图片地址。base 是无字 4K 底图（2026-12-08 用 p8_render 从 h_m.npy 重渲的），
 *  其余是旧的 2048 带字缩略图。 */
const MAP_FILES: Record<string, string> = {
  base: 'base-4096.jpg',            /* 无字地形（p8_render 从 h_m.npy 重渲） */
  'v20-regions': 'base-regions.jpg', /* 无字区域图（按 regions.npy 上色） */
};
function mapSrc(tag: string): string {
  return `./worldmap/${MAP_FILES[tag] || `${tag}.jpg`}`;
}


/** 地图扩展（第二百四十一轮）：作者让 AI 自己写的功能。
 *  约定见 `public/worldmap/ext/index.js`。加载失败一律吞掉 —— 扩展写坏不能把地图搞崩。
 *  ⚠️ 这里**不做沙箱**：作者明确要求放开（连删数据也不拦），这是自用工具。 */
async function loadMapExt(subbar: HTMLElement, api: {
  layer: string; zoom: number; width: number; height: number;
  toast: (m: string) => void;
  toPx: (x: number, y: number) => [number, number];
}): Promise<void> {
  let mod: { ext?: { name?: string; buttons?: { label: string; run: (ctx: null, a: unknown) => void }[] } };
  try {
    /* 加时间戳避免浏览器缓存住旧版（AI 改完刷新就能生效） */
    /* 相对**页面**而不是 JS bundle —— 否则会解析成 /assets/worldmap/... 直接 404 */
    const url = new URL(`worldmap/ext/index.js?v=${Date.now()}`, location.href).href;
    mod = await import(/* @vite-ignore */ url);
  } catch (e) {
    console.warn('[map-ext] 加载失败（不影响地图）：', e);
    return;
  }
  const ext = mod && mod.ext;
  if (!ext || !Array.isArray(ext.buttons)) return;
  for (const b of ext.buttons) {
    const btn = document.createElement('button');
    btn.className = 'plain';
    btn.textContent = b.label;
    btn.style.cssText = 'font-size:12.5px;padding:5px 10px;flex:0 0 auto;';
    btn.addEventListener('click', () => {
      try { b.run(null, api); } catch (e) { api.toast('扩展出错：' + (e instanceof Error ? e.message : String(e))); }
    });
    subbar.appendChild(btn);
  }
}

/** 当前看的是哪一层（记在 localStorage，下次进来接着看） */
function mapLayer(): string {
  try {
    const v = localStorage.getItem('lk-map-layer');
    if (v && MAP_LAYERS.some((x) => x.tag === v)) return v;
  } catch (e) { /* 无痕 */ }
  return MAP_LAYERS[0].tag;
}

async function renderMap(box: HTMLElement): Promise<void> {
  const cur = mapLayer();
  box.innerHTML = `
    <div class="maptip" id="maptip"></div>
    <div class="mapwrap" id="mapwrap">
      <div class="mapplane" id="mapplane">
        <img class="mapimg" id="mapimg" src="${mapSrc(cur)}" alt="" draggable="false" />
        <img class="mapbound" id="mapbound" src="./worldmap/bounds-inner.png?v=${Date.now()}" alt="" draggable="false" />
        <svg class="mapvec" id="mapvec" viewBox="0 0 2 1" preserveAspectRatio="none"></svg>
      </div>
    </div>`;
  const wrap = document.getElementById('mapwrap') as HTMLElement | null;
  const img = document.getElementById('mapimg') as HTMLImageElement | null;
  const sel = document.getElementById('lw') as HTMLSelectElement | null;
  const subbar = document.querySelector('.bar') as HTMLElement | null;
  if (!wrap || !img) return;

  /* 图层下拉在顶栏（不在页面里），这里负责填选项 */
  if (sel) {
    mountPicker(sel as unknown as HTMLElement, MAP_LAYERS.map((l) => ({ value: l.tag, label: l.label })), cur, (v) => {
      try { localStorage.setItem('lk-map-layer', v); } catch (e) { /* 无痕 */ }
      void renderMap(box);
    });
  }

  /* 相机：世界(图片显示尺寸) → 屏幕。默认就放大到 2 倍（第二百三十一轮）。
     钳制规则按创作者的说法：**图边缘最多拖到屏幕中心**，再远就拉不出去。 */
  const BASE_Z = 2;
  let z = BASE_Z, tx = 0, ty = 0;
  let iw = 0, ih = 0;      /* 图片在 z=1 时的显示尺寸 */

  const measure = (): void => {
    iw = wrap.clientWidth;
    ih = img.naturalHeight && img.naturalWidth ? (iw * img.naturalHeight) / img.naturalWidth : iw * 0.5;
  };

  const clamp = (): void => {
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    const zx = iw * z;       /* 缩放后的图宽 */
    const zy = ih * z;
    /* 图边缘最多拖到屏幕中心 —— 再远就拉不出去（创作者要的手感） */
    tx = Math.max(W / 2 - zx, Math.min(W / 2, tx));
    ty = Math.max(H / 2 - zy, Math.min(H / 2, ty));
    if (zx <= W) tx = (W - zx) / 2;      /* 图比屏窄就居中 */
    if (zy <= H) ty = (H - zy) / 2;
  };

  const plane = document.getElementById('mapplane') as HTMLElement | null;
  /* ⚠️ 这里**不能**用 transform: scale()：那会把 mapplane（含 SVG 轮廓）
     合成成一个图层再放大，整个图层被光栅化 ⇒ 连矢量边缘都会糊（用户 2026-12-08 报的正是这个）。
     改成直接设宽度 —— 浏览器按新尺寸重新采样，SVG 也按 viewBox 重新绘制，才是真矢量。 */
  /* 拖动时**只挪位置** —— 改宽度会让浏览器每帧重新光栅化 4096 底图 + 那条巨型 SVG，必卡。
     缩放（会改宽度）攒到松手时再应用一次。 */
  const moveOnly = (): void => {
    if (!plane) return;
    plane.style.left = `${tx}px`;
    plane.style.top = `${ty}px`;
  };

  const paint = (): void => {
    if (!plane) return;
    plane.style.width = `${iw * z}px`;
    plane.style.left = `${tx}px`;
    plane.style.top = `${ty}px`;
    /* 线宽按缩放重算 —— 目标是屏幕上恒定 1.1 CSS px。
       viewBox 宽 2，图在屏幕上是 iw*z 像素 ⇒ 1 个 viewBox 单位 = (iw*z)/2 像素。
       ⚠️ 不能用 vector-effect: non-scaling-stroke —— 这个 SVG 带 preserveAspectRatio="none"，
          浏览器会忽略它，于是 stroke-width 被当成 viewBox 单位 ⇒ 放大后变得极粗。 */
    const unitPx = (iw * z) / 2;
    const w = unitPx > 0 ? 1.1 / unitPx : 0.001;
    document.querySelectorAll('#mapvec path[data-lw]').forEach((el) => {
      (el as SVGPathElement).setAttribute('stroke-width', String(w));
    });
  };

  const reset = (): void => {
    measure();
    z = BASE_Z;
    /* 默认把图**水平居中**（纵向从顶开始，因为地图是 2:1 的宽图） */
    tx = (wrap.clientWidth - iw * z) / 2;
    ty = 0;
    clamp();
    paint();
  };

  /* 气候区轮廓（第二百三十二轮起）：42 个区的精细矢量轮廓，来自 regions.json。
     描边**不透明** —— 相邻区会共享一条边，半透明时两条叠起来颜色更深，看着像"粗细不均"。 */
  void (async () => {
    const svg = document.getElementById('mapvec') as unknown as SVGSVGElement | null;
    if (!svg) return;
    try {
      const res = await fetch(`./worldmap/regions.json?v=${Date.now()}`);
      /* regions.json 现在是「按距离合并过的线段」：相邻区共享的边只留一条，
         所以线宽不用再减半补偿了。 */
      const data = (await res.json()) as { merged?: string };
      if (!data.merged) return;
      const NS = 'http://www.w3.org/2000/svg';
      const el = document.createElementNS(NS, 'path');
      el.setAttribute('d', data.merged);
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke', '#4a3c2c');
      el.setAttribute('stroke-linecap', 'butt');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('data-lw', '1');
      /* ⚠️ 不能用 vector-effect: non-scaling-stroke —— 这个 SVG 带 preserveAspectRatio="none"，
         多数浏览器会忽略它，于是 stroke-width 被当成「viewBox 单位」（1 单位 = 半个图宽），
         0.35 就变成一百多像素。
         改成自己算：viewBox 宽 2，图在屏幕上是 iw*z 像素 ⇒ 1 单位 = iw*z/2 像素；
         要屏幕上恒定 1.1px，就是 1.1 ÷ (iw*z/2)。 */
      const unitPx = (iw * z) / 2;
      el.setAttribute('stroke-width', String(unitPx > 0 ? 1.1 / unitPx : 0.001));
      svg.appendChild(el);
    } catch (e) { /* 没有轮廓就不画，不影响底图 */ }
  })();

  /* 图片加载完才量得到尺寸 */
  if (img.complete) reset(); else img.addEventListener('load', reset);

  /* 矢量层总开关（第二百四十三轮）：区域描边 + 点 + 线 + 闭合区，一次全开全关 */
  let vecOn = true;
  try { vecOn = localStorage.getItem('lk-map-vec') !== '0'; } catch (e) { /* 无痕 */ }
  const vecBtn = document.getElementById('vec');
  const applyVec = (): void => {
    const v = document.getElementById('mapvec');
    if (v) v.style.display = vecOn ? '' : 'none';
    const b = document.getElementById('mapbound');
    if (b) b.style.display = vecOn ? '' : 'none';
    if (vecBtn) vecBtn.classList.toggle('is-on', vecOn);
  };
  applyVec();
  if (vecBtn) {
    vecBtn.onclick = () => {
      vecOn = !vecOn;
      try { localStorage.setItem('lk-map-vec', vecOn ? '1' : '0'); } catch (e) { /* 无痕 */ }
      applyVec();
    };
  }

  /* 挂扩展按钮（没有扩展文件就什么也不做） */
  if (subbar) {
    void loadMapExt(subbar, {
      layer: cur,
      zoom: z,
      width: wrap.clientWidth,
      height: wrap.clientHeight,
      toast: (m) => {
        const tip = document.getElementById('maptip');
        if (tip) { tip.textContent = m; tip.style.display = 'block'; }
      },
      toPx: (x, y) => [x * (iw * z) / 2 + tx, y * (ih * z) + ty],
    });
  }

  let sel2 = sel;
  if (sel2) {
    sel2.addEventListener('change', () => {
      const t = sel2.value;
      try { localStorage.setItem('lk-map-layer', t); } catch (e) { /* 无痕 */ }
      img.src = mapSrc(t);
      /* 换图层保持当前视野 */
      img.addEventListener('load', () => { measure(); clamp(); paint(); }, { once: true });
    });
  }

  /* ── 手势：单指拖 / 双指缩放（自己算，浏览器已经不让缩页面了）── */
  const pts = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; z: number; cx: number; cy: number; tx: number; ty: number } | null = null;
  const local = (ev: PointerEvent) => {
    const r = wrap.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  wrap.addEventListener('pointerdown', (ev) => {
    wrap.setPointerCapture(ev.pointerId);
    pts.set(ev.pointerId, local(ev));
    if (pts.size === 2) {
      /* 双指缩放期间藏掉矢量层 —— 那条 path 有几百万字符，
         每帧跟着缩放开销太大，必卡。松手再显示。 */
      const sv = document.getElementById('mapvec');
      if (sv) sv.style.visibility = 'hidden';
      const [a, b] = [...pts.values()];
      pinch = {
        d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, tx, ty,
      };
    }
  });

  wrap.addEventListener('pointermove', (ev) => {
    if (!pts.has(ev.pointerId)) return;
    const prev = pts.get(ev.pointerId)!;
    const p = local(ev);
    pts.set(ev.pointerId, p);

    if (pts.size >= 2 && pinch) {
      const [a, b] = [...pts.values()];
      const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const nz = Math.max(1, Math.min(8, pinch.z * (d / pinch.d)));
      /* 以双指中点为锚缩放 */
      const wx = (pinch.cx - pinch.tx) / pinch.z;
      const wy = (pinch.cy - pinch.ty) / pinch.z;
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      z = nz;
      tx = cx - wx * nz;
      ty = cy - wy * nz;
      clamp();
      paint();
      return;
    }
    if (pts.size === 1) {
      tx += p.x - prev.x;
      ty += p.y - prev.y;
      clamp();
      moveOnly();
    }
  });

  const up = (ev: PointerEvent) => {
    pts.delete(ev.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 0) {
      paint();                                    /* 按最终缩放重排一次 */
      const sv = document.getElementById('mapvec');
      if (sv) sv.style.visibility = 'visible';    /* 矢量层恢复 */
    }
  };
  wrap.addEventListener('pointerup', up);
  wrap.addEventListener('pointercancel', up);
}

/* ── 实验室：灵感 / 结构体 / 回收站 / 备份（全是只读，除了灵感是本地抽卡）── */
function renderLab(box: HTMLElement): void {
  box.innerHTML = `
    <div class="fill">
      <div class="labrow" data-lab="inspire"><b>灵感触发器</b><span>抽组合，看看能撞出什么</span></div>
      <div class="labrow" data-lab="cfg"><b>AI 设置</b><span>供应商 / Key / 模型</span></div>
      <div class="labrow" data-lab="schema"><b>结构体</b><span>这个世界有哪些类型、各有哪些字段</span></div>
      <div class="labrow" data-lab="trash"><b>回收站</b><span>删掉的东西还在这儿（只读）</span></div>
      <div class="labrow" data-lab="backups"><b>备份</b><span>数据文件的快照（只读）</span></div>
    </div>`;
  box.querySelectorAll<HTMLElement>('.labrow').forEach((row) => {
    row.addEventListener('click', () => {
      const which = row.dataset.lab;
      if (which === 'inspire') void openInspire();
      if (which === 'cfg') { openCfg(); return; }
      else if (which === 'schema') void openSchema();
      else if (which === 'trash') void openList('回收站', '/api/trash', (it: any) => [it.name, fmtDate(it.at)]);
      else if (which === 'backups') void openList('备份', '/api/backups', (it: any) => [it.label || it.name, fmtDate(it.at)]);
    });
  });
}

function fmtDate(ms?: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function openPanel(title: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'panel';
  el.innerHTML = `
    <div class="sheet__head"><h2>${escapeHtml(title)}</h2><button class="plain" data-close>返回</button></div>
    <div class="sheet__body" id="panel-body"></div>`;
  document.body.appendChild(el);
  el.querySelector('[data-close]')!.addEventListener('click', () => el.remove());
  return el.querySelector('#panel-body') as HTMLElement;
}

async function openList(title: string, path: string, line: (it: any) => [string, string]): Promise<void> {
  const body = openPanel(title);
  body.innerHTML = `<div class="empty">正在读……</div>`;
  try {
    const res = await api(path);
    const data = await res.json();
    const items = (data && data.items) || [];
    if (!items.length) { body.innerHTML = `<div class="empty">空的</div>`; return; }
    body.innerHTML = items.map((it: any) => {
      const [a, b] = line(it);
      return `<div class="row"><span class="row__name">${escapeHtml(a)}</span><span class="row__meta">${escapeHtml(b)}</span></div>`;
    }).join('');
  } catch (e) {
    body.innerHTML = `<div class="empty">读不出来：${escapeHtml(e instanceof Error ? e.message : String(e))}</div>`;
  }
}

async function openSchema(): Promise<void> {
  const body = openPanel('结构体');
  body.innerHTML = `<div class="empty">正在读……</div>`;
  try {
    const res = await api(`/api/schema?world=${encodeURIComponent(worldName())}`);
    const data = await res.json();
    const types = Object.values((data && data.types) || {}) as { id: string; name: string; fields?: { name: string }[] }[];
    if (!types.length) { body.innerHTML = `<div class="empty">这个世界还没有定义类型</div>`; return; }
    body.innerHTML = types.map((t) => `
      <div class="sec">
        <div class="sec__t">${escapeHtml(t.name || t.id)} <span class="sec__n">${(t.fields || []).length} 个字段</span></div>
        <div class="sec__f">${(t.fields || []).map((f) => escapeHtml(f.name)).join(' · ') || '还没定义字段'}</div>
      </div>`).join('');
  } catch (e) {
    body.innerHTML = `<div class="empty">读不出来</div>`;
  }
}

/* 灵感触发器：配方与远控台那版一致（外形 / 剧情 / 物品），词库从桌面拿 */
const RECIPES: Record<string, [string, string[]][]> = {
  look: [
    ['外形', ['发色', '发型', '瞳', '体型', '肤色']],
    ['身体', ['角', '耳', '尾', '翅']],
    ['服装', ['上衣', '下装', '鞋', '套装']],
    ['饰品', ['头饰', '发饰', '颈饰']],
    ['符号', ['主题意象', '代表色']],
    ['气质', ['表层性格', '气质']],
  ],
  story: [
    ['身份', ['职业', '身份地位', '种族']],
    ['内核', ['深层性格', '秘密', '恐惧', '执念']],
    ['关系', ['关系']],
    ['能力', ['能力', '弱点']],
    ['符号', ['主题意象', '自然意象', '气味']],
    ['目标', ['目标', '背景经历']],
  ],
  item: [
    ['武器', ['武器']],
    ['法器/道具', ['法器', '道具']],
    ['随身', ['随身物', '坐骑']],
    ['穿着', ['上衣', '下装', '套装', '鞋']],
    ['配饰', ['头饰', '颈饰', '手饰', '腰饰', '背部装饰']],
    ['杂物', ['食物', '眼镜', '袜']],
  ],
};

let libCache: Record<string, string[]> | null = null;

/** 抽一把。`locks` 里锁住的（按 cat）原样保留 —— 这是远控台那版的核心手感：
 *  想留住「发色=霜白」就把它锁上，重抽只换别的。 */
function roll(recipe: string, locks?: Map<string, string>): { group: string; cat: string; word: string }[] {
  const lib = libCache || {};
  const spec = RECIPES[recipe] || RECIPES.look;
  const out: { group: string; cat: string; word: string }[] = [];
  for (const [group, cats] of spec) {
    /* 这一组里有没有锁着的？有就优先用它（锁住的那一项不再随机换 cat） */
    const lockedCat = cats.find((c) => locks && locks.has(c));
    if (lockedCat) {
      out.push({ group, cat: lockedCat, word: locks!.get(lockedCat)!, });
      continue;
    }
    const usable = cats.filter((c) => Array.isArray(lib[c]) && lib[c].length);
    if (!usable.length) continue;
    const cat = usable[Math.floor(Math.random() * usable.length)];
    const words = lib[cat];
    out.push({ group, cat, word: words[Math.floor(Math.random() * words.length)] });
  }
  return out;
}

/** 全随机：从词库里随便挑 6 个不同分类。
 *  ⚠️ `prev` 是用来**保住锁住项的位置**的 —— 原来每次重新挑 6 个分类、锁住的那项被推到最前面，
 *  看着就是「锁了也变了」。现在锁住的槽原样留着，只换没锁的。 */
function rollAny(
  prev?: { group: string; cat: string; word: string }[],
  locks?: Map<string, string>,
): { group: string; cat: string; word: string }[] {
  const lib = libCache || {};
  const cats = Object.keys(lib).filter((c) => Array.isArray(lib[c]) && lib[c].length);
  const slots: ({ group: string; cat: string; word: string } | null)[] = Array(6).fill(null);
  const used = new Set<string>();

  /* 先把锁住的填回它原来那个槽 */
  if (prev && locks) {
    prev.forEach((it, i) => {
      if (i < 6 && locks.has(it.cat)) { slots[i] = { group: '随机', cat: it.cat, word: locks.get(it.cat)! }; used.add(it.cat); }
    });
  }
  /* 剩下的槽随机补（避开已经用掉的分类） */
  for (let i = 0; i < 6; i++) {
    if (slots[i]) continue;
    const pool = cats.filter((c) => !used.has(c));
    if (!pool.length) break;
    const cat = pool[Math.floor(Math.random() * pool.length)];
    used.add(cat);
    slots[i] = { group: '随机', cat, word: lib[cat][Math.floor(Math.random() * lib[cat].length)] };
  }
  return slots.filter(Boolean) as { group: string; cat: string; word: string }[];
}

async function openInspire(): Promise<void> {
  const body = openPanel('灵感触发器');
  body.innerHTML = `<div class="empty">正在读词库……</div>`;
  if (!libCache) {
    try {
      const res = await api('/api/lib');
      const data = await res.json();
      libCache = (data && data.lib) || {};
    } catch (e) { libCache = {}; }
  }

  /* 状态：配方 / 抽出来的组合 / 每个分类锁住的值 / 收藏 */
  let recipe = 'look';
  let combo = roll(recipe);
  const locks = new Map<string, string>();
  const saves = (): { at: number; combo: { group: string; cat: string; word: string }[] }[] => {
    try { return JSON.parse(localStorage.getItem('lk-inspire-saves') || '[]'); } catch (e) { return []; }
  };
  const pushSave = (): void => {
    const list = saves();
    list.push({ at: Date.now(), combo });
    try { localStorage.setItem('lk-inspire-saves', JSON.stringify(list.slice(-200))); } catch (e) { /* 无痕 */ }
  };

  const paint = (): void => {
    body.innerHTML = `
      <div class="insp-tabs">
        ${([['look', '外形'], ['story', '剧情'], ['item', '物品'], ['any', '全随机']] as const)
          .map(([k, t]) => `<button class="plain${recipe === k ? ' is-on' : ''}" data-recipe="${k}">${t}</button>`).join('')}
      </div>
      <div class="insp-list">
        ${combo.map((x, i) => `
          <div class="insp-item">
            <div class="insp-item__main">
              <button class="insp-cat${locks.has(x.cat) ? ' is-locked' : ''}" data-catlock="${i}">
                ${locks.has(x.cat) ? '🔒 ' : ''}${escapeHtml(x.group)} · ${escapeHtml(x.cat)}
              </button>
              <div class="insp-item__word">${escapeHtml(x.word)}</div>
            </div>
            <button class="insp-lock" data-one="${i}">换</button>
          </div>`).join('')}
      </div>
      <div class="insp-actions">
        <button class="plain" id="insp-again">换一批</button>
        <button class="plain" id="insp-save">收藏这组</button>
        <button class="plain" id="insp-open">收藏 ${saves().length}</button>
      </div>
      <div class="colsec" id="colsec"></div>`;

    body.querySelectorAll<HTMLElement>('[data-recipe]').forEach((b) => {
      b.addEventListener('click', () => {
        const r = b.dataset.recipe || 'look';
        recipe = r;
        locks.clear();
        combo = r === 'any' ? rollAny() : roll(r);
        paint();
      });
    });
    /* 点分类标签 = 锁 / 解锁（锁住的项，别的操作都不会换它） */
    body.querySelectorAll<HTMLElement>('[data-catlock]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.catlock);
        const it = combo[idx];
        if (!it) return;
        if (locks.has(it.cat)) locks.delete(it.cat);
        else locks.set(it.cat, it.word);
        paint();
      });
    });
    /* 右边那个「换」只换这一项；这一项锁住了就不换 */
    body.querySelectorAll<HTMLElement>('[data-one]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.one);
        const it = combo[idx];
        if (!it) return;
        if (locks.has(it.cat)) return;          /* 锁住的不换 */
        const lib = libCache || {};
        const words = lib[it.cat];
        if (!Array.isArray(words) || !words.length) return;
        let w = it.word;
        for (let t = 0; t < 12 && w === it.word; t++) w = words[Math.floor(Math.random() * words.length)];
        combo[idx] = { ...it, word: w };
        paint();
      });
    });
    document.getElementById('insp-again')?.addEventListener('click', () => {
      combo = recipe === 'any' ? rollAny(combo, locks) : roll(recipe, locks);
      paint();
    });
    document.getElementById('insp-save')?.addEventListener('click', () => { pushSave(); paint(); });
    document.getElementById('insp-open')?.addEventListener('click', () => { openInspireSaves(); });
    /* 配色区（从远控台搬过来的），跟灵感触发器共用这一页 */
    const colsec = document.getElementById('colsec');
    if (colsec) { try { renderColor(colsec); } catch (e) { console.error('[col]', e); } }
  };
  paint();
}


/* ── 配色（第二百五十八轮，从远控台搬过来）──
   远控台那版有「模式 / 预设风格 / 偏向 / 色相 / 逐色锁 / 存风格」六件事，
   手机这版保留前五件（存风格先不做，等有需要再说）。 */

type Col = { hex: string; h: number; s: number; l: number };

const COL_MODES: [string, string][] = [
  ['mix', '混合'], ['mono', '单色'], ['analog', '邻近'],
  ['comp', '互补'], ['split', '分裂'], ['triad', '三角'],
];
/** 风格预设：从远控台的 `palette.js` 原文搬过来的 15 组（s=饱和度区间，l=明度区间，
 *  lStep=明度阶梯，lJitter=每档抖动量，h=限定色相区间）。 */
interface ColStyle { s: [number, number]; l: [number, number]; lStep?: number; lJitter?: number; h?: [number, number] }
const COL_STYLES: Record<string, ColStyle> = {
  '自由': { s: [55, 85], l: [32, 76], lStep: 11, lJitter: 0 },
  '日系软涂': { s: [26, 46], l: [64, 92], lStep: 5, lJitter: 8 },
  '莫兰迪': { s: [10, 25], l: [55, 75] },
  '赛博霓虹': { s: [70, 100], l: [45, 65] },
  '复古胶片': { s: [30, 50], l: [40, 60] },
  '水彩': { s: [15, 35], l: [80, 93] },
  '暗夜': { s: [40, 60], l: [20, 40] },
  '森系': { s: [35, 55], l: [45, 65], h: [70, 150] },
  '大地色': { s: [25, 45], l: [35, 60], h: [15, 50] },
  '黑白灰': { s: [0, 8], l: [15, 85], lStep: 14, lJitter: 8 },
  '暖阳': { s: [35, 60], l: [60, 85], h: [25, 60] },
  '冷雾': { s: [15, 35], l: [55, 80], h: [170, 230] },
  '奶油粉彩': { s: [20, 40], l: [80, 93] },
  '高饱和POP': { s: [85, 100], l: [50, 70] },
  '厚涂油画': { s: [45, 70], l: [30, 60] },
};

function hsl2hex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  const f = (v: number): string => {
    const n = Math.max(0, Math.min(255, Math.round((v + m) * 255)));
    return ('0' + n.toString(16)).slice(-2);
  };
  return ('#' + f(r) + f(g) + f(b)).toUpperCase();
}

function hex2hsl(hex: string): { h: number; s: number; l: number } {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return { h: 0, s: 0, l: 0 };
  const r = parseInt(m[1], 16) / 255, g = parseInt(m[2], 16) / 255, b = parseInt(m[3], 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = 0;
  if (d > 1e-9) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

/** 模式决定 5 个色位的色相关系 */
function colHues(mode: string, base: number): number[] {
  if (mode === 'mono') return [base, base, base, base, base];
  if (mode === 'analog') return [base - 40, base - 20, base, base + 20, base + 40];
  if (mode === 'comp') return [base, base, base + 180, base + 180, base];
  if (mode === 'split') return [base, base + 150, base + 210, base + 165, base + 195];
  if (mode === 'triad') return [base, base + 120, base + 240, base + 60, base + 180];
  return [base, base + 28, base + 56, base + 180, base + 208];
}

function renderColor(body: HTMLElement): void {
  const K = 'lk-col';
  const st = (() => {
    try { return JSON.parse(localStorage.getItem(K) || '{}') as Record<string, unknown>; } catch (e) { return {}; }
  })();
  let mode = String(st.mode || 'mix');
  let style = String(st.style || '日系软涂');
  let bias = Number(st.bias) || 0;                 /* 0..100，越右越往中心收 */
  let hueLock: number | null = st.hue === '' || st.hue === undefined ? null : Number(st.hue);
  let colors: Col[] = Array.isArray(st.colors) && (st.colors as Col[]).length === 5
    ? (st.colors as Col[])
    : [];
  /* 锁按**槽位索引**记（0-4）。原来按 hex 记，重抽后锁住的会被塞回前面几个槽 ⇒ 位置乱跳。 */
  const locked = new Set<number>(Array.isArray(st.locked) ? (st.locked as number[]) : []);

  const save = (): void => {
    try {
      localStorage.setItem(K, JSON.stringify({
        mode, style, bias, hue: hueLock === null ? '' : hueLock,
        colors, locked: [...locked],
      }));
    } catch (e) { /* 无痕 */ }
  };

  let prevColors: Col[] = [];
  const rollNow = (): void => {
    prevColors = colors.slice();
    const preset = COL_STYLES[style] || COL_STYLES['自由'];
    /* 色相：锁了就固定；预设限定了区间就落在区间里；否则全随机 */
    let base: number;
    if (hueLock !== null) {
      base = hueLock;
    } else if (preset.h) {
      base = preset.h[0] + Math.random() * (preset.h[1] - preset.h[0]);
    } else {
      base = Math.random() * 360;
    }
    const hs = colHues(mode, base);
    const [sLo, sHi] = preset.s;
    const [lLo, lHi] = preset.l;
    const step = preset.lStep ?? (lHi - lLo) / 5;
    const jit = preset.lJitter ?? step;
    colors = hs.map((h, i) => {
      const s = sLo + Math.random() * (sHi - sLo);
      const baseL = lLo + i * step;
      let l = baseL + Math.random() * jit;
      /* 偏向：明度往区间中心收 */
      const mid = (lLo + lHi) / 2;
      l = l + (mid - l) * (bias / 100) * 0.7;
      const hex = hsl2hex(h, s, Math.min(lHi, Math.max(lLo, l)));
      const c = hex2hsl(hex);
      return { hex, h: Math.round(c.h), s: Math.round(c.s), l: Math.round(c.l) };
    });
    /* 锁住的槽原样保留 */
    colors = colors.map((c, i) => (locked.has(i) && prevColors[i] ? prevColors[i] : c));
    save();
  };

  if (!colors.length) rollNow();

  const paint = (): void => {
    body.innerHTML = `
      <div class="col-modes">
        ${COL_MODES.map(([k, t]) => `<button class="plain${mode === k ? ' is-on' : ''}" data-mode="${k}">${t}</button>`).join('')}
      </div>
      <div class="col-row">
        <span class="col-lab">风格</span>
        <div class="col-picker-wrap">
          <button class="plain col-picker" id="col-style-btn">${escapeHtml(style)}<span class="col-picker__caret">▾</span></button>
        </div>
      </div>
      <div class="col-row">
        <span class="col-lab">偏向</span>
        <input id="col-bias" type="range" min="0" max="100" step="5" value="${bias}" class="col-range" />
        <button class="plain${hueLock !== null ? ' is-on' : ''}" id="col-hue-t">${hueLock === null ? '色相:自动' : `色相:${Math.round(hueLock)}°`}</button>
      </div>
      ${hueLock !== null ? `<div class="col-row"><input id="col-hue" type="range" min="0" max="360" step="1" value="${Math.round(hueLock)}" class="col-hue-range" /></div>` : ''}
      <div class="col-swatches">
        ${colors.map((c, i) => `
          <div class="swatch" data-copy="${c.hex}">
            <div class="swatch__chip" style="background:${c.hex}"></div>
            <div class="swatch__hex">${c.hex}</div>
            <button class="swatch__lock${locked.has(i) ? ' is-on' : ''}" data-lock="${i}">${locked.has(i) ? '锁' : '换'}</button>
          </div>`).join('')}
      </div>
      <div class="col-actions">
        <button class="plain" id="col-roll">换一组</button>
        <button class="plain" id="col-copy">复制整组</button>
      </div>`;

    body.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.mode || 'mix';
        locked.clear();
        rollNow();
        paint();
      });
    });
    /* 风格下拉：点按钮**只插入/移除那个浮层**，不重建整块 ——
       重建会把刚绑上的事件一起换掉，表现就是「点了没反应」。 */
    const styleBtn = document.getElementById('col-style-btn');
    const styleWrap = body.querySelector('.col-picker-wrap');
    styleBtn?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (!styleWrap) return;
      if (styleWrap.querySelector('.col-list')) { styleWrap.querySelector('.col-list')?.remove(); return; }
      const list = document.createElement('div');
      list.className = 'col-list';
      list.innerHTML = Object.keys(COL_STYLES)
        .map((k) => `<button class="col-list__item${k === style ? ' is-on' : ''}" data-style="${escapeHtml(k)}">${escapeHtml(k)}</button>`)
        .join('');
      styleWrap.appendChild(list);
      list.querySelectorAll<HTMLElement>('[data-style]').forEach((b) => {
        b.addEventListener('click', (e2) => {
          e2.stopPropagation();
          style = b.dataset.style || '自由';
          locked.clear();
          rollNow();
          paint();
        });
      });
    });
    (document.getElementById('col-bias') as HTMLInputElement | null)?.addEventListener('change', (e) => {
      bias = Number((e.target as HTMLInputElement).value) || 0;
      rollNow();
      paint();
    });
    document.getElementById('col-hue-t')?.addEventListener('click', () => {
      hueLock = hueLock === null ? Math.round(colors[0]?.h || 200) : null;
      paint();
    });
    (document.getElementById('col-hue') as HTMLInputElement | null)?.addEventListener('change', (e) => {
      hueLock = Number((e.target as HTMLInputElement).value);
      rollNow();
      paint();
    });
    body.querySelectorAll<HTMLElement>('[data-lock]').forEach((b) => {
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const i = Number(b.dataset.lock);
        if (!colors[i]) return;
        if (locked.has(i)) locked.delete(i); else locked.add(i);
        save();
        paint();
      });
    });
    body.querySelectorAll<HTMLElement>('[data-copy]').forEach((b) => {
      b.addEventListener('click', () => {
        const hex = b.dataset.copy || '';
        void navigator.clipboard?.writeText(hex).then(() => {
          const tip = document.getElementById('maptip');
          if (tip) { tip.textContent = `已复制 ${hex}`; tip.style.display = 'block'; }
        }).catch(() => { /* 没剪贴板就静默 */ });
      });
    });
    document.getElementById('col-roll')?.addEventListener('click', () => {
      rollNow();     /* 锁住的槽在 rollNow 里按索引保留，这里不用再管 */
      paint();
    });
    document.getElementById('col-copy')?.addEventListener('click', () => {
      const all = colors.map((c) => c.hex).join(' ');
      void navigator.clipboard?.writeText(all).catch(() => { /* 忽略 */ });
    });
  };
  paint();
}

/** 收藏过的组合（点开看，可以再放回当前这把） */
function openInspireSaves(): void {
  const body = openPanel('收藏的灵感');
  const list = (() => {
    try { return JSON.parse(localStorage.getItem('lk-inspire-saves') || '[]'); } catch (e) { return []; }
  })() as { at: number; combo: { group: string; cat: string; word: string }[] }[];
  if (!list.length) {
    body.innerHTML = `<div class="empty">还没收藏过</div>`;
    return;
  }
  body.innerHTML = list.slice().reverse().map((s, i) => `
    <div class="insp-save">
      <div class="insp-save__head">${new Date(s.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>
      <div class="insp-save__body">${s.combo.map((x) => escapeHtml(x.word)).join(' · ')}</div>
      <button class="plain" data-del="${list.length - 1 - i}">删</button>
    </div>`).join('');
  body.querySelectorAll<HTMLElement>('[data-del]').forEach((b) => {
    b.addEventListener('click', () => {
      const idx = Number(b.dataset.del);
      const all = (() => {
        try { return JSON.parse(localStorage.getItem('lk-inspire-saves') || '[]'); } catch (e) { return []; }
      })() as unknown[];
      all.splice(idx, 1);
      try { localStorage.setItem('lk-inspire-saves', JSON.stringify(all)); } catch (e) { /* 无痕 */ }
      openInspireSaves();
    });
  });
}

/* ── 设定库 ── */
function renderCodex(box: HTMLElement): void {
  /* 搜索框和「图/列表」都在顶栏里（第一百八十五轮：不再单占一行，也去掉刷新按钮） */
  box.innerHTML = `
    ${codexView === 'list' ? crumbsHtml() : ''}
    <div class="fill" id="pane"></div>`;
  const q = document.getElementById('q') as HTMLInputElement | null;
  if (q) {
    q.value = query;
    /* 用 oninput 覆盖式绑定：renderView 会反复进来，addEventListener 会越绑越多 */
    q.oninput = () => { query = q.value.trim(); renderView(); };
  }
  const vw = document.getElementById('vw') as HTMLElement | null;
  if (vw) vw.onclick = () => { codexView = codexView === 'list' ? 'graph' : 'list'; renderView(); };
  bindCrumbs(box);
  const pane = document.getElementById('pane') as HTMLElement;
  if (codexView === 'list') {
    pane.innerHTML = listHtml();
    bindRows(pane);
  } else {
    void renderGraph(pane);
  }
}

/** 面包屑点哪层回哪层（顺便把搜索清掉） */
function bindCrumbs(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('.crumb[data-folder]').forEach((b) => {
    b.addEventListener('click', () => {
      folder = b.dataset.folder || '';
      query = '';
      renderView();
    });
  });
}

/** 一条搜索结果（第二百一十轮）：上面带路径的文件名，下面一行原文摘要，命中的字反色强调。
 *  搜索结果全是文件，不用再放文件夹/文件图标 —— 那是给浏览用的。 */
function hitRow(e: Entry): string {
  const q = query.trim();
  const text = String(e.text || '').replace(/\s+/g, ' ');
  const low = text.toLowerCase();
  const ql = q.toLowerCase();
  const i = ql ? low.indexOf(ql) : -1;
  let snip: string;
  if (i >= 0) {
    const start = Math.max(0, i - 16);
    const end = Math.min(text.length, i + q.length + 34);
    snip = (start > 0 ? '…' : '')
      + escapeHtml(text.slice(start, i))
      + '<mark>' + escapeHtml(text.slice(i, i + q.length)) + '</mark>'
      + escapeHtml(text.slice(i + q.length, end))
      + (end < text.length ? '…' : '');
  } else {
    snip = escapeHtml(text.slice(0, 56)) || '（这条没有正文）';
  }
  /* 路径：搜索是跨世界的，所以世界名也要带上 */
  const world = (state?.worlds ?? []).find((w) => w.entries.some((x) => x.id === e.id))?.name || '';
  const dir = dirOf(e);
  const path = [world, dir].filter(Boolean).join(' / ');
  return `
    <div class="hit" data-id="${escapeHtml(e.id)}">
      <div class="hit__path">${path ? escapeHtml(path) + ' / ' : ''}${escapeHtml(e.name)}</div>
      <div class="hit__snip">${snip}</div>
    </div>`;
}

function listHtml(): string {
  const q = query.trim();

  /* 根层（还没进世界）：把每个世界当文件夹列出来 */
  if (!q && !codexWorld()) {
    const names = worldNames();
    if (!names.length) {
      return disconnectNote
        ? '<div class="empty">连不上电脑，读不到设定<br />—— AI 还能问答，只是不能浏览和改库。<br />要离线看库：登录页的「选择 vault 文件夹」。</div>'
        : '<div class="empty">还没导入任何世界</div>';
    }
    return names.map((n) => folderRow(n, n, `${countWorld(n)} 条`)).join('');
  }

  const list = filtered();
  const subs = q ? [] : subFolders();
  if (!subs.length && !list.length) {
    return `<div class="empty">${q ? '没搜到' : '这里还没有条目'}</div>`;
  }

  /* 第一百八十七轮：列表最上面固定一个「…」返回上一级（只在非根层出现，搜索时不出现）。
     它是文件夹图标但名字就是三个点，位置固定不参与排序 —— 一眼就是「往上走」。 */
  const upRow = (!q && folder)
    ? folderRow('...', folder.split('/').slice(0, -1).join('/'), '', 'up')
    : '';

  /* 文件夹和文件混在一起，按名字统一排（就像打开一个文件夹看到的样子） */
  type Item = { dir: true; name: string; path: string; meta: string } | { dir: false; e: Entry };
  const items: Item[] = [
    ...subs.map((name) => ({
      dir: true as const,
      name,
      path: folder ? `${folder}/${name}` : name,
      meta: '',
    })),
    ...list.map((e) => ({ dir: false as const, e })),
  ];
  items.sort((a, b) => {
    const an = a.dir ? a.name : a.e.name;
    const bn = b.dir ? b.name : b.e.name;
    return an.localeCompare(bn, 'zh');
  });

  return upRow + items.map((it) => (it.dir
    ? folderRow(it.name, it.path, it.meta)
    : q ? hitRow(it.e) : `<div class="row" data-id="${escapeHtml(it.e.id)}">
      ${ICO_FILE}
      <span class="row__name">${escapeHtml(it.e.name)}</span>
      <span class="row__meta">${escapeHtml(entryMeta(it.e))}</span>
    </div>`)).join('');
}

/* 第一百八十四轮：文件夹和文件用两套图标分清楚 ——
   文件夹：宽扁 + 左上标签页，**空心**（描边）；
   文件：竖版，**实心**，里面的横线挖成背景色。
   这样即便缩到 18px，空心/实心的差别也一眼看得出来。 */
const ICO_FOLDER = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.6 7.4A1.8 1.8 0 0 1 4.4 5.6h4.5l1.7 2.2h9A1.8 1.8 0 0 1 21.4 9.6v8.8a1.8 1.8 0 0 1-1.8 1.8H4.4a1.8 1.8 0 0 1-1.8-1.8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`;

const ICO_FILE = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5.8" y="2.8" width="12.4" height="18.4" rx="1.7" fill="currentColor"/><g stroke="var(--bg)" stroke-width="1.5" stroke-linecap="round"><line x1="8.9" y1="7.8" x2="12.9" y2="7.8"/><line x1="8.9" y1="11.1" x2="15.1" y2="11.1"/><line x1="8.9" y1="14.4" x2="14.5" y2="14.4"/><line x1="8.9" y1="17.7" x2="12.4" y2="17.7"/></g></svg>`;

function folderRow(name: string, path: string, meta: string, kind = ''): string {
  return `
    <div class="folder${kind ? ' folder--' + kind : ''}" data-folder="${escapeHtml(path)}">
      ${ICO_FOLDER}
      <span class="folder__name">${escapeHtml(name)}</span>
      ${meta ? `<span class="folder__meta">${escapeHtml(meta)}</span>` : ''}
      <span class="folder__go" aria-hidden="true">›</span>
    </div>`;
}

function bindRows(root: HTMLElement): void {
  const list = filtered();
  const open = (id: string | undefined) => {
    const e = list.find((x) => x.id === id);
    if (e) openDoc(e, query.trim() || undefined);
  };
  root.querySelectorAll<HTMLElement>('.row').forEach((row) => {
    row.addEventListener('click', () => open(row.dataset.id));
  });
  root.querySelectorAll<HTMLElement>('.hit').forEach((hit) => {
    hit.addEventListener('click', () => open(hit.dataset.id));
  });
  root.querySelectorAll<HTMLElement>('.folder').forEach((f) => {
    f.addEventListener('click', () => {
      folder = f.dataset.folder || '';
      query = '';
      /* 进了某个世界 ⇒ 同步 activeWorld（时间线/地图/实验室跟着走） */
      const n = codexWorld();
      if (n) {
        const i = state?.worlds.findIndex((w) => w.name === n) ?? -1;
        if (i >= 0) activeWorld = i;
      }
      graphCache = null;
      renderView();
    });
  });
}

/* ── 关系图（双链连出来的那张网）──
   第二百一十四轮重写：
    · **布局在虚拟大画布上跑，不往视口里夹** —— 原来 `Math.min(w-24, …)` 会把跑出去的节点压回边缘，
      一整片挤在框上，看着像"被吸住了"；
    · 布局完按实际包围盒 **fit 一次**（默认看到全图，含孤岛）；
    · 相机（缩放/平移）：单指拖空白平移、双指缩放、双指也能平移；
    · 点节点：第一下**只留它 + 邻居 + 子孙**，其余压暗；第二下进那一条。
   力学部分沿用以前的排斥 + 弹簧 + 向心，只是加了"跑远就减速"和更大的画布。 */
let gcam = { k: 1, x: 0, y: 0 };      /* 世界 → 屏幕：sx = wx*k + x */
let gsel = '';                        /* 当前选中的节点 id（空 = 没选，全亮） */
let gfit: { k: number; x: number; y: number } | null = null;

function layout(g: Graph): Graph {
  const n = g.nodes.length;
  if (!n) return g;

  /* d3-force + **不往屏幕里 fit**（第二百二十轮）。
     之前塌成一团不是力学的错，是我把上千像素的图硬缩进 390px —— 缩完间距只剩几像素，
     当然全叠在一起。现在按真实尺度铺开（绝大多数节点在屏幕外），靠双指缩放/单指拖动去看。
     参数：斥力 -2200（四叉树算，点数多了也不会崩）、弹簧 190、碰撞半径 72 防重叠。 */

  type Pt = GraphNode & { x?: number; y?: number };
  const hasLink = (x: GraphNode): boolean => x.degree > 0;
  const linked = g.nodes.filter(hasLink) as Pt[];
  const iso = g.nodes.filter((x) => !hasLink(x)) as Pt[];

  const R0 = 80 + Math.sqrt(Math.max(1, linked.length)) * 46;
  linked.forEach((nd, i) => {
    const a = (i / Math.max(1, linked.length)) * Math.PI * 2;
    nd.x = Math.cos(a) * R0 * (0.75 + Math.random() * 0.4);
    nd.y = Math.sin(a) * R0 * (0.75 + Math.random() * 0.4);
  });

  const byId = new Map<string, Pt>();
  for (const nd of linked) byId.set(nd.id, nd);
  const links = g.edges
    .filter((e) => byId.has(e.from) && byId.has(e.to))
    .map((e) => ({ source: byId.get(e.from)!, target: byId.get(e.to)! }));

  const sim = forceSimulation(linked as never)
    .force('link', forceLink(links as never).distance(260).strength(0.22))
    .force('charge', forceManyBody().strength(-2200).distanceMax(2600))
    .force('collide', forceCollide().radius(120).strength(1))
    .force('center', forceCenter(0, 0))
    .stop();

  for (let i = 0; i < 900; i++) sim.tick();

  /* 孤岛：排在最外一圈（离有连线的那团再远一点，别挤进去） */
  if (iso.length) {
    let far = 0;
    for (const nd of linked) far = Math.max(far, Math.hypot(nd.x || 0, nd.y || 0));
    const rr = Math.max(320, far * 1.2 + 120);
    iso.forEach((nd, t) => {
      const a = (t / iso.length) * Math.PI * 2 - Math.PI / 2;
      nd.x = Math.cos(a) * rr;
      nd.y = Math.sin(a) * rr;
    });
  }

  return g;
}

/** 一次好点选：该点 + 直接邻居 + 出边方向的子孙（两跳），其余压暗 */
function neighborhood(g: Graph, id: string): Set<string> {
  const out = new Map<string, string[]>();
  const adj = new Map<string, string[]>();
  for (const e of g.edges) {
    (out.get(e.from) || out.set(e.from, []).get(e.from)!).push(e.to);
    (adj.get(e.from) || adj.set(e.from, []).get(e.from)!).push(e.to);
    (adj.get(e.to) || adj.set(e.to, []).get(e.to)!).push(e.from);
  }
  const keep = new Set<string>([id]);
  for (const x of adj.get(id) || []) keep.add(x);          /* 直接相连，一起亮 */
  let frontier = [id];
  for (let hop = 0; hop < 2; hop++) {                       /* 再沿出边往下两跳 */
    const next: string[] = [];
    for (const f of frontier) {
      for (const t of out.get(f) || []) {
        if (keep.has(t)) continue;
        keep.add(t); next.push(t);
      }
    }
    frontier = next;
  }
  return keep;
}

async function renderGraph(pane: HTMLElement): Promise<void> {
  /* 根层（没进任何世界）= 画整个库；进了某个世界才只画它（第二百一十九轮） */
  const w = codexWorld();
  pane.innerHTML = `<div class="empty">正在摆……</div>`;
  let g: Graph;
  if (graphCache && graphCache.world === w) {
    g = graphCache.g;
  } else {
    const res = await api(`/api/graph?world=${encodeURIComponent(w)}`);
    const data = await res.json();
    g = ((data && data.graph) || { nodes: [], edges: [] }) as Graph;
    layout(g);
    graphCache = { world: w, g };
  }
  const W = Math.max(200, pane.clientWidth);
  const H = Math.max(240, pane.clientHeight - 76);

  const cv = document.createElement('canvas');
  cv.className = 'graph';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  cv.style.width = W + 'px';
  cv.style.height = H + 'px';
  cv.style.touchAction = 'none';      /* 手势自己管，别让浏览器抢去滚页面 */
  pane.innerHTML = '';
  pane.appendChild(cv);
  const ctx = cv.getContext('2d') as CanvasRenderingContext2D;

  const pos = new Map<string, { x: number; y: number }>();
  for (const n of g.nodes) pos.set(n.id, { x: (n as any).x, y: (n as any).y });

  /** 默认视野：把全部节点（含孤岛）塞进屏幕，四周留 28px */
  const fit = (): { k: number; x: number; y: number } => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pos.values()) {
      if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
    }
    if (!Number.isFinite(x0)) return { k: 1, x: W / 2, y: H / 2 };
    /* 初始视野对准「有连线的那团」（孤岛在外圈，出屏没关系，靠手势拖过去看）。
       整张图按真实尺度铺开，不再硬缩到装下 —— 那才是之前叠成一坨的根因。 */
    let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
    for (const nd of g.nodes) {
      if (!(nd.degree > 0)) continue;
      const q = pos.get(nd.id);
      if (!q) continue;
      if (q.x < lx0) lx0 = q.x;
      if (q.x > lx1) lx1 = q.x;
      if (q.y < ly0) ly0 = q.y;
      if (q.y > ly1) ly1 = q.y;
    }
    if (!Number.isFinite(lx0)) {
      const k0 = 0.6;
      return { k: k0, x: W / 2 - ((x0 + x1) / 2) * k0, y: H / 2 - ((y0 + y1) / 2) * k0 };
    }
    const pad2 = 34;
    const bw2 = Math.max(1, lx1 - lx0), bh2 = Math.max(1, ly1 - ly0);
    const k = Math.min((W - pad2 * 2) / bw2, (H - pad2 * 2) / bh2);
    return { k, x: W / 2 - ((lx0 + lx1) / 2) * k, y: H / 2 - ((ly0 + ly1) / 2) * k };
  };
  gfit = fit();
  gcam = { ...gfit };

  const draw = (): void => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const { k, x: tx, y: ty } = gcam;
    const keep = gsel ? neighborhood(g, gsel) : null;
    ctx.lineWidth = Math.max(0.5, k * 1.1);
    for (const e of g.edges) {
      const a = pos.get(e.from); const b = pos.get(e.to);
      if (!a || !b) continue;
      const on = !keep || (keep.has(e.from) && keep.has(e.to));
      ctx.strokeStyle = on ? 'rgba(64,96,28,.38)' : 'rgba(64,96,28,.08)';
      ctx.beginPath();
      ctx.moveTo(a.x * k + tx, a.y * k + ty);
      ctx.lineTo(b.x * k + tx, b.y * k + ty);
      ctx.stroke();
    }
    for (const n of g.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      const sx = p.x * k + tx, sy = p.y * k + ty;
      if (sx < -40 || sy < -40 || sx > W + 40 || sy > H + 40) continue;
      const on = !keep || keep.has(n.id);
      const r = (n.kind === 'node' ? 4.5 : 5.5) * Math.max(0.85, Math.min(1.6, k));
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.globalAlpha = on ? 1 : 0.16;
      ctx.fillStyle = n.id === gsel ? '#9ec262' : (n.kind === 'node' ? '#6f6f66' : '#40601c');
      ctx.fill();
      if (n.degree > 0) { ctx.strokeStyle = '#e4e1d9'; ctx.lineWidth = 0.9; ctx.stroke(); }
      ctx.globalAlpha = 1;
      if (!on || !n.degree) continue;
      ctx.font = `${Math.max(9, Math.min(14, 11 * k))}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(232,229,218,.95)';
      const nm = n.name.length > 9 ? n.name.slice(0, 9) + '…' : n.name;
      ctx.fillText(nm, sx, sy - r - 4);
    }
  };
  draw();

  /* ── 手势：单指拖 = 平移；双指 = 缩放 + 平移；单指轻点 = 选中 / 进入 ── */
  const pts = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number; t: number } | null = null;
  let pinch: { d: number; k: number; cx: number; cy: number; tx: number; ty: number } | null = null;
  let moved = false;

  const local = (ev: PointerEvent) => {
    const r = cv.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  cv.addEventListener('pointerdown', (ev) => {
    cv.setPointerCapture(ev.pointerId);
    const p = local(ev);
    pts.set(ev.pointerId, p);
    if (pts.size === 1) { start = { ...p, t: Date.now() }; moved = false; pinch = null; }
    if (pts.size === 2) {
      /* 双指缩放期间藏掉矢量层 —— 那条 path 有几百万字符，
         每帧跟着缩放开销太大，必卡。松手再显示。 */
      const sv = document.getElementById('mapvec');
      if (sv) sv.style.visibility = 'hidden';
      const [a, b] = [...pts.values()];
      pinch = {
        d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        k: gcam.k, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2,
        tx: gcam.x, ty: gcam.y,
      };
    }
  });

  cv.addEventListener('pointermove', (ev) => {
    if (!pts.has(ev.pointerId)) return;
    const prev = pts.get(ev.pointerId)!;
    const p = local(ev);
    pts.set(ev.pointerId, p);

    if (pts.size >= 2 && pinch) {
      const [a, b] = [...pts.values()];
      const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const k = Math.max(0.15, Math.min(4, pinch.k * (d / pinch.d)));
      /* 以双指中心为锚点缩放 */
      const wx = (pinch.cx - pinch.tx) / pinch.k;
      const wy = (pinch.cy - pinch.ty) / pinch.k;
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      gcam = { k, x: cx - wx * k, y: cy - wy * k };
      moved = true;
      draw();
      return;
    }

    if (pts.size === 1) {
      const dx = p.x - prev.x, dy = p.y - prev.y;
      if (Math.abs(dx) + Math.abs(dy) > 0.5) moved = true;
      gcam = { ...gcam, x: gcam.x + dx, y: gcam.y + dy };
      draw();
    }
  });

  const up = (ev: PointerEvent) => {
    const p = pts.get(ev.pointerId);
    pts.delete(ev.pointerId);
    if (pts.size < 2) pinch = null;
    if (!p || !start) return;
    const isTap = !moved && Date.now() - start.t < 400
      && Math.hypot(p.x - start.x, p.y - start.y) < 12;
    if (!isTap) return;
    /* 命中哪颗：屏幕距离 24px 内算点到 */
    let best: GraphNode | null = null;
    let bestD = 24 * 24;
    for (const n of g.nodes) {
      const q = pos.get(n.id);
      if (!q) continue;
      const sx = q.x * gcam.k + gcam.x, sy = q.y * gcam.k + gcam.y;
      const d = (sx - p.x) ** 2 + (sy - p.y) ** 2;
      if (d < bestD) { bestD = d; best = n; }
    }
    if (!best) { gsel = ''; draw(); return; }          /* 点空白 = 取消选中 */
    if (gsel !== best.id) { gsel = best.id; draw(); return; }   /* 第一下：只高亮它这一片 */
    const e = worldEntries().find((x2) => x2.id === best!.id);
    if (e) openDoc(e);                                  /* 第二下：进去 */
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);

  /* 双击空白 = 复位到全图 */
  cv.addEventListener('dblclick', () => { gsel = ''; gfit = fit(); gcam = { ...gfit }; draw(); });

  if (!g.edges.length) {
    const tip = document.createElement('div');
    tip.className = 'graphtip';
    tip.textContent = `这个世界还没有双链（${g.nodes.length} 个孤岛）—— 在电脑的正文里打 [[ 连起来，这里就会长成一张网`;
    pane.appendChild(tip);
  }
}

/* ── 时间线（竖着读，年份尺跟着滚）── */
function renderTimeline(box: HTMLElement): void {
  const all = (tlWorld
    ? (state?.worlds.find((w) => w.name === tlWorld)?.entries ?? [])
    : (state?.worlds ?? []).flatMap((w) => w.entries)).filter((e) => e.kind === 'node');
  const nodes = pickTimeline ? all.filter((e) => (e.timeline || '') === pickTimeline) : all;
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
/* ── 文档内的双链跳转（第一百八十九轮）──
   点正文里的 [[名字]] 直接翻到那条；「返回」按栈一层层退。
   面包屑不动 —— 它表示的是**列表在哪层**，跟文档之间的跳转是两回事，混一起会乱。
   退回去时把来源链接标成已访问（.is-visited），一眼看出刚才是从哪条跳过来的。 */
let docStack: { entry: Entry; link: string }[] = [];
let curDoc: Entry | null = null;
const docVisited = new Set<string>();   /* 本会话内点过的链接名 */

/** 在当前世界里按名字找条目（同名取第一条，跟桌面双链的取向一致）。
 *  双链常带路径（`[[整理/第一世界/角色|角色索引]]`），全名找不到就退一步按最后一段找。 */
function findByName(name: string): Entry | null {
  const n = name.trim();
  if (!n) return null;
  const w = state?.worlds.find((x) => x.name === codexWorld()) ?? state?.worlds[activeWorld];
  const list = w?.entries ?? [];
  const hit = list.find((e) => e.name === n);
  if (hit) return hit;
  const seg = n.split('/').pop() || '';
  if (seg && seg !== n) return list.find((e) => e.name === seg) ?? null;
  return null;
}

function showDoc(e: Entry): void {
  curDoc = e;
  (document.getElementById('dt') as HTMLElement).textContent = e.name;
  (document.getElementById('dm') as HTMLElement).textContent = entryMeta(e);
  const db = document.getElementById('db') as HTMLElement;
  const src = (e.text || '').trim();
  if (!src) {
    db.textContent = '（这条还没有正文）';
  } else {
    /* 第一百八十六轮：按 Markdown 渲染（原来 textContent 直接倒出来，# / - / ** 全是原文）。
       html:false ⇒ 正文里的 HTML 不会被当标签执行，安全；breaks:true ⇒ 单个换行也当换行，
       中文笔记大多是「一行一条」，不这样会挤成一坨。
       第一百八十九轮：能匹配到条目的双链才做成可点的 <a>，匹配不到的保持淡色纯文字
       （库里大量 [[整理/…/索引]] 指向没导入的索引文件，全标红会很吵）。
       第一百九十轮：源文件里有一批 `#正文：` 这种「# 后面没空格」的写法，标准 Markdown 不认，
       渲染前统一补空格（只补行首 1–6 个 # 后面紧跟非空白的情况，不影响 #标签 之类）。 */
    const normalized = src.replace(/^(#{1,6})([^\s#])/gm, '$1 $2');
    /* 兜底：`**常态（蚀兽）**是日常` 这种「** 紧贴全角括号」的写法，CommonMark 的
       left/right-flanking 判定会失败，渲染完还留着星号。这时内容已经 escape 过，
       把残留的 **…** 直接换成 <strong> 是安全的（只匹配不含尖括号的片段）。 */
    const rendered = md.render(normalized).replace(/\*\*([^*<>\n]+?)\*\*/g, '<strong>$1</strong>');
    db.innerHTML = rendered.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
      (_m, a: string, b?: string) => {
        const nm = a.trim();
        const label = escapeHtml(b || a);
        if (!findByName(nm)) return `<span class="wl is-dead">${label}</span>`;
        const cls = 'wl' + (docVisited.has(nm) ? ' is-visited' : '');
        return `<a class="${cls}" data-nm="${escapeHtml(nm)}">${label}</a>`;
      });
    db.querySelectorAll<HTMLElement>('.wl[data-nm]').forEach((a) => {
      a.addEventListener('click', () => {
        const nm = a.dataset.nm || '';
        const target = findByName(nm);
        if (!target) return;
        if (curDoc) docStack.push({ entry: curDoc, link: nm });
        docVisited.add(nm);
        showDoc(target);
        (document.querySelector('#sheet .sheet__body') as HTMLElement | null)?.scrollTo(0, 0);
      });
    });
  }
  (document.getElementById('sheet') as HTMLElement).classList.add('is-on');
}

/** 从列表点进来：栈清空。`hit` = 从搜索结果进来的话，把命中的词卷到眼前 */
function openDoc(e: Entry, hit?: string): void {
  docStack = [];
  showDoc(e);
  if (hit) {
    const db = document.getElementById('db');
    if (db) setTimeout(() => highlightIn(db, hit), 60);   /* 等排版落定再量位置 */
  }
}

/** 返回：有栈就退一层，没栈就关掉 */
function docUp(): void {
  const prev = docStack.pop();
  if (prev) {
    showDoc(prev.entry);
    (document.querySelector('#sheet .sheet__body') as HTMLElement | null)?.scrollTo(0, 0);
    return;
  }
  curDoc = null;
  (document.getElementById('sheet') as HTMLElement).classList.remove('is-on');
}

/* ── AI 抽屉开关（第一百九十五／二百零五轮）── */
/* ── 右栏边缘把手（第二百二十二轮）──
   捏住右栏左边缘那条竖线往左拖 = 逐渐全屏，松手吸附（>92% 全屏，否则回 88vw）。

   ⚠️ 「在消息列表里左滑 / 右滑」试过（第二百二十三轮），**撤掉了**：
      它和列表的纵向滚动抢手势，往左滑想滚动时会误触发全屏。
      那条留到打包成 App 之后再做（那时可以用原生手势 + 避开浏览器边缘后退）。 */
function bindChatGrip(): void {
  const chat = document.getElementById('chat');
  const grip = document.getElementById('grip');
  if (!chat || !grip) return;
  const HOME = 'min(88vw, 430px)';
  const minW = (): number => Math.min(window.innerWidth * 0.55, 320);

  let startX = 0, startW = 0, dragging = false;
  grip.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    grip.setPointerCapture(ev.pointerId);
    startX = ev.clientX;
    startW = chat.getBoundingClientRect().width;
    dragging = true;
    chat.classList.add('is-drag');
  });
  grip.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const w = startW - (ev.clientX - startX);          /* 往左拖 = 变宽 */
    chat.style.setProperty('--chatw', Math.max(minW(), Math.min(window.innerWidth, w)) + 'px');
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    chat.classList.remove('is-drag');
    const full = chat.getBoundingClientRect().width > window.innerWidth * 0.92;
    chat.classList.toggle('is-full', full);
    chat.style.setProperty('--chatw', full ? '100vw' : HOME);
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);

  /* 全屏时：标题栏右滑退回（只在这一种情况下用右滑） */
  const head = chat.querySelector('.chat__head') as HTMLElement | null;
  if (!head) return;
  let hx = 0, hy = 0, armed = false;
  head.addEventListener('pointerdown', (ev) => {
    if ((ev.target as HTMLElement).closest('button')) return;
    hx = ev.clientX; hy = ev.clientY; armed = true;
  });
  head.addEventListener('pointerup', (ev) => {
    if (!armed) return;
    armed = false;
    if (!chat.classList.contains('is-full')) return;
    const dx = ev.clientX - hx, dy = ev.clientY - hy;
    if (dx > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      chat.classList.remove('is-full');
      chat.style.setProperty('--chatw', HOME);
    }
  });
}

function openChat(): void {
  document.getElementById('chat')?.classList.add('is-on');
  document.getElementById('cmask')?.classList.add('is-on');
  (document.getElementById('say') as HTMLInputElement | null)?.focus();
}
function closeChat(): void {
  closeSessDrawer();
  document.getElementById('chat')?.classList.remove('is-on');
  document.getElementById('cmask')?.classList.remove('is-on');
}

/* ── 加载 ── */
async function load(force = false): Promise<void> {
  if (!force && state) return;

  /* 离线模式：直接用本地那份 md 现算，不发请求 */
  if (wantLocal()) {
    if (!localFiles) { renderLogin(); return; }
    const local = parseVault(localFiles) as unknown as State;
    state = local;
    graphCache = null;
    applyTheme(local.theme);
    if (!document.getElementById('view')) renderShell();
    renderWorlds();
    renderView();
    paintSessionName();
    return;
  }

  try {
    const res = await api('/api/state');
    const data = (res.ok ? await res.json() : null) as State | null;
    if (!data || !data.ok) {
      /* 连不上 ≠ 没配对（第一百九十九轮）：电脑关了就只是没数据，
         别把人赶回登录页 —— 给一份空 state 让界面开起来，AI 直连照样能用。
         token 本身还留着，电脑一开刷新就恢复。 */
      if (!token()) { renderLogin(); return; }
      state = { ok: true, generatedAt: Date.now(), worlds: [] } as State;
      disconnectNote = true;
    } else {
      state = data;
      disconnectNote = false;
    }
  } catch (e) {
    if (!token()) { renderLogin(); return; }
    state = { ok: true, generatedAt: Date.now(), worlds: [] } as State;
    disconnectNote = true;
  }
  graphCache = null;
  applyTheme(state.theme);
  if (!document.getElementById('view')) renderShell();
  renderWorlds();
  renderView();
  paintSessionName();
  renderMsgs();          /* 刷新后把这段对话画回来 */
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

/** 手机此刻在看什么 —— 拼在每条消息前面，省得每次手动引用（第一百九十四轮）。
 *  在看某条文档 ⇒ 报它的路径；只在文件夹里 ⇒ 报文件夹路径。 */
function contextLine(): string {
  if (!codexWorld()) return '';
  const parts = folder.split('/');
  if (curDoc) {
    const p = String(curDoc.path || '');
    return p ? `【我在看：${p}】` : `【我在看：${curDoc.name}】`;
  }
  return `【我在看：${parts.join(' / ')}】`;
}

/** 桌面那份服务在不在（1.5 秒就放弃，别让手机干等） */
async function deskAlive(): Promise<boolean> {
  try {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 1500);
    const r = await api('/api/state', { signal: c.signal });
    clearTimeout(t);
    return r.ok || r.status === 401;
  } catch (e) { return false; }
}

/** 保证有一个手机自己的会话（第一次进来自动建一个） */
function ensureMsSession(): string {
  if (isMsId(sessionId)) return sessionId;
  const list = msList();
  if (list.length) {
    sessionId = list[0].id;
    sessionName = list[0].name;
  } else {
    const s = msNew('手机会话');
    sessionId = s.id;
    sessionName = s.name;
  }
  try { localStorage.setItem('lk-session', sessionId); } catch (e) { /* 无痕 */ }
  paintSessionName();
  return sessionId;
}

/** 把手机这份最近几轮拼成一段，带给电脑那边跑（电脑不维护手机的历史） */
function msHistoryBlock(id: string): string {
  const arr = (msHist()[id] || []).slice(-6);
  if (!arr.length) return '';
  const lines = arr.map((m) => `${m.role === 'user' ? '我' : '你'}：${String(m.content).replace(/\s+/g, ' ').slice(0, 260)}`);
  return `【之前聊过（这段只是给你接上话，不用复述）】\n${lines.join('\n')}`;
}

/** 直连模式：手机自己调 API，不经过电脑（第一百九十八轮）。
 *  ⚠️ 这条路上**没有工具** —— 只能问答和解释，改不了库。
 *     要改库还是得让电脑那一轮跑（工具全在桌面渲染进程里）。 */

/* ── 工具调用（第二百七十轮）──
   目标：正文不再每次塞给 AI，只告诉它「用户在看哪个文件」，它想看就自己调。
   工具全部**本地执行**（数据本来就在 state 里），不依赖电脑。 */

const AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read',
      description: '读一个条目的正文。path 用 search / children 拿到的那个路径。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '形如「第一世界/_设定/地理/气候区/07-xxx.md」' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: '按关键词搜全库，返回命中的条目路径和一行摘要。',
      parameters: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '关键词' },
          limit: { type: 'number', description: '最多返回几条，默认 12' },
        },
        required: ['q'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'children',
      description: '列某个目录下的条目（世界名可以是空的，表示全库）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '目录路径，空字符串 = 全库根' },
        },
        required: [],
      },
    },
  },
];

/** 所有条目摊平成一维（带世界名） */
function allEntries(): (Entry & { world: string })[] {
  const out: (Entry & { world: string })[] = [];
  for (const w of state?.worlds || []) {
    for (const e of w.entries || []) out.push({ ...e, world: w.name });
  }
  return out;
}

/** 一行摘要：去掉 markdown 记号，取前 70 字 */
function summaryOf(e: Entry): string {
  const t = String(e.text || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.slice(0, 70);
}

/** 执行一个工具，返回给 AI 的字符串（出错也返回文字，别抛） */
function runTool(name: string, args: Record<string, unknown>): string {
  const all = allEntries();
  if (name === 'read') {
    const p = String(args.path || '');
    const hit = all.find((e) => (e.path || '') === p) || all.find((e) => (e.path || '').endsWith(p));
    if (!hit) return `没找到「${p}」。先用 search 或 children 找准确路径。`;
    return `【${hit.name}】${hit.world}/${hit.path || ''}\n\n${String(hit.text || '（空）').slice(0, 6000)}`;
  }
  if (name === 'search') {
    const q = String(args.q || '').trim();
    if (!q) return '关键词是空的。';
    const lim = Math.min(30, Number(args.limit) || 12);
    const low = q.toLowerCase();
    const hits = all
      .filter((e) => e.name.toLowerCase().includes(low) || String(e.text || '').toLowerCase().includes(low))
      .slice(0, lim);
    if (!hits.length) return `没搜到「${q}」。`;
    return hits.map((e) => `- ${e.world}/${e.path || e.name}：${summaryOf(e)}`).join('\n');
  }
  if (name === 'children') {
    const p = String(args.path || '').replace(/\/+$/, '');
    const kids = new Set<string>();
    for (const e of all) {
      const full = `${e.world}/${e.path || ''}`;
      if (p && !full.startsWith(p)) continue;
      const rest = p ? full.slice(p.length).replace(/^\/+/, '') : full;
      if (!rest) continue;
      const head = rest.split('/')[0];
      kids.add(rest.includes('/') ? `${head}/` : head);
    }
    const list = [...kids].sort().slice(0, 120);
    return list.length ? list.join('\n') : '这个目录是空的。';
  }
  return `没有叫 ${name} 的工具。`;
}

/**
 * 带工具的对话循环。最多 MAX_ROUND 轮，防止 AI 一直要工具要不停。
 * 注意：工具调用那几轮**不流式渲染**（边流边解析 tool_calls 太容易出错），
 *      最后一轮纯文本时才走流式。
 */
const MAX_ROUND = 3;

/** URL 带 ?dbg=1 时把原始 SSE 打到控制台（查思考内容在哪个字段用） */
const DEBUG_SSE = (() => { try { return new URLSearchParams(location.search).get('dbg') === '1'; } catch (e) { return false; } })();



/** 解析 DeepSeek 的 DSML 文本工具调用。
 *
 *  这个端点（deepseek-flash + 流式 + tools）实测**不走原生 tool_calls**，
 *  而是把调用写成文本：
 *    <||DSML||calls>
 *    <||DSML||invoke name="children">
 *    <||DSML||parameter name="path" string="true">元设定</||DSML||parameter>
 *    </||DSML||invoke>
 *    </||DSML||calls>
 *  与其跟它斗，不如**认这个格式**：解析出来照样执行。
 *  返回 [] 表示这段文本里没有工具调用。 */
function parseDsml(text: string): { name: string; args: Record<string, unknown> }[] {
  const out: { name: string; args: Record<string, unknown> }[] = [];

  /* 格式二：<tool-call><name>children</name><arguments><path>总览/</path></arguments></tool-call>
     （模型有时不用 DSML，改用这种 XML） */
  const xmlRe = /<tool-call>\s*<name>([^<]+)<\/name>\s*<arguments>([\s\S]*?)<\/arguments>\s*<\/tool-call>/gi;
  let x: RegExpExecArray | null;
  while ((x = xmlRe.exec(text))) {
    const args: Record<string, unknown> = {};
    const aRe = /<([A-Za-z_][\w-]*)>([\s\S]*?)<\/\1>/g;
    let a: RegExpExecArray | null;
    while ((a = aRe.exec(x[2]))) args[a[1]] = a[2].trim();
    out.push({ name: x[1].trim(), args });
  }
  if (out.length) return out;

  if (!/<[|｜]{2}DSML[|｜]{2}/i.test(text)) return out;
  const blockRe = /<[|｜]{2}DSML[|｜]{2}\s*invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/[|｜]{2}DSML[|｜]{2}\s*invoke\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text))) {
    const name = m[1];
    const body = m[2];
    const args: Record<string, unknown> = {};
    const pRe = /<[|｜]{2}DSML[|｜]{2}\s*parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/[|｜]{2}DSML[|｜]{2}\s*parameter\s*>/gi;
    let p: RegExpExecArray | null;
    while ((p = pRe.exec(body))) args[p[1]] = p[2].trim();
    out.push({ name, args });
  }
  return out;
}

/** 把模型漏出来的工具调用痕迹全剥掉：DSML 文本协议、裸 JSON、工具调用行。
 *  历史里可能存着旧版本漏进去的内容，重画时也要过一遍。 */
function stripToolNoise(t: string): string {
  return String(t || '')
    .replace(/```(?:json)?\s*\{[\s\S]*?"(?:name|arguments)"[\s\S]*?\}\s*```/g, '')
    .replace(/\{\s*"name"\s*:\s*"(?:read|search|children)"[\s\S]*?\}\s*\}/g, '')
    .replace(/^.*(?:tool_call|调用\s*(?:read|search|children)\s*\()[^\n]*$/gim, '')
    .replace(/<[|｜]{2}DSML[|｜]{2}[\s\S]*?(?:<\/[|｜]{2}DSML[|｜]{2}calls>|$)/gi, '')
    .replace(/<\/?[|｜]{2}DSML[|｜]{2}[^>\n]*>?/gi, '')
    /* <tool-call> XML 格式整块扔掉 */
    .replace(/<tool-call>[\s\S]*?<\/tool-call>/gi, '')
    .trim();
}

async function sayDirect(raw: string, ctx: string, ai: HTMLElement | null): Promise<void> {
  const cfg = loadCfg();
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) {
    ai?.remove();
    pushMsg('is-err', '没配 AI：点右上角齿轮填 API Key（离线时只能问答，改库要电脑在）');
    return;
  }
  const cur = curDoc as Entry | null;
  /* 正文**不再**每次都塞进来（原来塞前 4000 字，长文档还是撑爆、短文档又浪费）。
     只告诉 AI「用户在看哪一条」，它想读哪个就用 read / search / children 自己调。
     ⚠️ 别再改回塞正文 —— 用户明确要求：正文不发，AI 按需自己调。 */
  const watching = cur ? `${cur.name}（路径 ${cur.path || '无'}）` : '没打开任何条目';
  const sys = '你是灵框的助手，帮创作者想世界观、解释设定、找前后矛盾。回答用中文。坦诚、直给，该反对就反对，别客套、别堆免责声明。'
    + '\n\n你有三个工具可以读这个世界的资料：read(path) 读一条正文、search(q) 搜关键词、children(path) 列目录。'
    + '需要具体内容就调，别猜、别编。'
    + '\n\n用户当前在看：' + watching
    + '（**别在回答里复述这句**，别说"你现在正在看…"）。';
  const sid = ensureMsSession();
  const past = (msHist()[sid] || []).slice(0, -1);
  const el = ai || pushMsg('is-ai', '');
  let acc = '';
  let think = '';         /* 思考内容（reasoning_content），折成一条显示 */

  /* 流式：边收边渲染。markdown 每来一小段就整段重渲染一次太费，攒到 60ms 一次。 */
  /* 每来一段就画一次。原来是攒 60ms 再画 —— 加上服务端本身就成块吐，
     两下一叠加就变成「一大段一大段蹦」。改成按帧画。 */
  let pending = 0;
  const paint = (): void => {
    if (!el) return;
    el.classList.add('doc');
    /* 思考内容折成一行：标题显示「思考」+ 首行，点开看全文。
       正文还没来的时候整块就是这条折叠，来了就排在它下面。 */
    const thinkHtml = think
      ? `<details class="think"><summary>思考 · ${escapeHtml(think.split('\n').find((x) => x.trim()) || '…').slice(0, 40)}</summary>`
        + `<div class="think__body">${escapeHtml(think)}</div></details>`
      : '';
    /* 流式过程中 DSML 是一点点吐出来的 —— 中间态会露成正文。
       一旦检测到工具调用标记，就只显示状态，别把标签/工具结果糊到脸上。 */
    const callingTool = /<\s*[|｜]{2}\s*DSML/i.test(acc) || /<tool-call>\s*<name>/i.test(acc);
    el.innerHTML = thinkHtml + (callingTool
      ? '<span class="tool-calling">调用工具中…</span>'
      : renderAi(acc || (think ? '' : '…')));
    bindAiLinks(el);
    const box = document.getElementById('msgs');
    if (box) box.scrollTop = box.scrollHeight;
  };
  const schedule = (): void => {
    if (pending) return;
    pending = requestAnimationFrame(() => { pending = 0; paint(); }) as unknown as number;
  };

  const base = cfg.baseUrl.replace(/\/+$/, '');
  /* 别按模型名猜支不支持 tools —— DeepSeek 现在的模型名是 deepseek-flash / deepseek-v4-pro，
     而且**思考模式下也支持工具调用**（V3.2 起）。做法：**试**，4xx 就记下来不再发。 */
  const noToolsKey = 'lk-ai-notools-' + String(cfg.model || '');
  let noTools = false;
  try { noTools = localStorage.getItem(noToolsKey) === '1'; } catch (e) { /* 无痕 */ }
  const msgs: Record<string, unknown>[] = [
    { role: 'system', content: sys },
    /* ⚠️ 必须过滤：历史里有一行 role='tools' 是给界面画「调用了 X」那行小字用的，
       API 只认 system / user / assistant / tool，直接发过去会 422
       （unknown variant `tools`）。 */
    ...past.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: ctx ? `${ctx}\n${raw}` : raw },
  ];

  /* ── 工具阶段：AI 要先读文件就让它读，最多 MAX_ROUND 轮 ── */
  const usedTools: string[] = [];
  try {
    for (let round = 0; round < MAX_ROUND && !noTools; round++) {
      const r = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          messages: msgs,
          /* ⚠️ 实测：不显式传 thinking 时 API **不返回 reasoning_content**（文档说默认开，实测没有）。
             必须显式 enabled，才会先吐思考、再吐正文。 */
          thinking: { type: 'enabled' },
          reasoning_effort: 'high',

          ...(noTools ? {} : { tools: AI_TOOLS }),
          stream: false,
        }),
      });
      if (!r.ok) {
        /* 4xx 基本就是「这模型不认 tools」⇒ 记下来，以后不再发 */
        if (r.status >= 400 && r.status < 500) {
          try { localStorage.setItem(noToolsKey, '1'); } catch (e) { /* 无痕 */ }
        }
        break;
      }
      const j = (await r.json()) as {
        choices?: { message?: {
          content?: string;
          /** 思考模式下的思维链。**带 tools 的请求必须原样回传**，否则 API 400。 */
          reasoning_content?: string;
          tool_calls?: { id: string; function: { name: string; arguments: string } }[];
        }; finish_reason?: string }[];
      };
      const m = j.choices?.[0]?.message;
      if (!m || !m.tool_calls || !m.tool_calls.length) break;   /* 没要工具，进流式 */

      /* ⚠️ reasoning_content 必须一起回传 —— 官方文档：带 tools 的请求不回传会 400 */
      msgs.push({
        role: 'assistant',
        content: m.content || '',
        ...(m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}),
        tool_calls: m.tool_calls,
      });
      for (const tc of m.tool_calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>; } catch (e) { /* 参数不是合法 JSON */ }
        const out = runTool(tc.function.name, args);
        if (DEBUG_SSE) console.log('[tool]', tc.function.name, args, '→', out.slice(0, 200));
        usedTools.push(tc.function.name);
        msgs.push({ role: 'tool', tool_call_id: tc.id, content: out });
      }
    }
  } catch (e) { /* 工具阶段网络失败，继续按纯文本走 */ }

  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: msgs,
        thinking: { type: 'enabled' },     /* 显式开：不传的话 API 不返回 reasoning_content */
        reasoning_effort: 'high',
        ...(noTools ? {} : { tools: AI_TOOLS }),
        stream: true,
      }),
    });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      ai?.remove();
      pushMsg('is-err', `AI 接口 HTTP ${res.status}${t ? '：' + t.slice(0, 120) : ''}`);
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.startsWith('data:')) {
          const d = line.slice(5).trim();
          if (d && d !== '[DONE]') {
            try {
              const j = JSON.parse(d) as { choices?: { delta?: Record<string, unknown> }[] };
              const dl = (j.choices?.[0]?.delta || {}) as {
                content?: string; reasoning_content?: string; reasoning?: string; thinking?: string;
              };
              /* 调试：打开 ?dbg=1 就能在控制台看到原始 SSE 行，用来查思考内容到底在哪个字段 */
              if (DEBUG_SSE) {
                /* 只看 delta 里有哪些字段 —— 完整 JSON 太长，关键就是字段名 */
                const dd = (j.choices?.[0]?.delta || {}) as Record<string, unknown>;
                const keys = Object.keys(dd);
                const preview: Record<string, string> = {};
                for (const k of keys) {
                  const v = dd[k];
                  preview[k] = typeof v === 'string' ? v.slice(0, 60) : JSON.stringify(v).slice(0, 60);
                }
                console.log('[sse] keys=' + JSON.stringify(keys), preview);
              }
              /* R1 先吐一大段 reasoning_content（思考过程），**然后**才吐正文。
                 原来只接 content ⇒ 思考阶段屏幕上一直空白，正文一到就是整坨蹦出来。
                 现在思考也驱动重绘（用「想…」占位），打字感就连续了。 */
              const rc = dl.reasoning_content || dl.reasoning || dl.thinking;
              if (rc) { think += rc; schedule(); }
              if (dl?.content) { acc += dl.content; schedule(); }
            } catch (e) { /* 半截 JSON，跳过 */ }
          }
        }
        nl = buf.indexOf('\n');
      }
    }
    if (pending) { cancelAnimationFrame(pending); pending = 0; }
    /* 有些供应商不支持 tools，会把 {"name":"read","arguments":...} 当正文吐出来。
       这种情况把那坨东西剥掉，别让用户看见。 */
    /* 流式这一轮模型可能又把工具调用写成 DSML 文本（这个端点流式下不走原生 tool_calls）。
       解析出来跑掉，再补一次**非流式**请求拿真正的答案 —— 否则用户只看到一堆标签。 */
    const dsml = parseDsml(acc);
    if (dsml.length) {
      acc = '';
      think = '';
      msgs.push({ role: 'assistant', content: '' });
      if (DEBUG_SSE) console.log('[dsml]', dsml);
      for (const c of dsml) {
        usedTools.push(c.name);
        const out = runTool(c.name, c.args);
        if (DEBUG_SSE) console.log('[tool]', c.name, c.args, '→', out.slice(0, 200));
        msgs.push({ role: 'user', content: `【工具 ${c.name} 的结果】\n${out}` });
      }
      /* 补一次**不带 thinking、不带 tools** 的请求拿最终答案 ——
         带 thinking 时 API 要求回传 reasoning_content，这里的历史没那个字段，容易 400。 */
      const r2 = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages: msgs, stream: false }),
      });
      if (DEBUG_SSE) console.log('[followup] status=' + r2.status);
      if (r2.ok) {
        const j2 = (await r2.json()) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] };
        acc = String(j2.choices?.[0]?.message?.content || '');
      } else {
        if (DEBUG_SSE) console.log('[followup] body=' + (await r2.text()).slice(0, 300));
      }
    }
    acc = stripToolNoise(acc);
    if (!acc.trim()) acc = '（模型没返回内容）';
    paint();
    /* 工具调用记录：折叠成一行小字（用户要求：不要裸露代码，一行就够）。
       放在正文前面，`<details>` 点开才展开。 */
    if (usedTools.length) {
      const uniq = [...new Set(usedTools)];
      /* 存进历史：切屏 / 刷新重画时这行小字还在 */
      msHistPush(sid, 'tools' as never, `调用了 ${uniq.join('、')} 共 ${usedTools.length} 次`);
      const note = document.createElement('details');
      note.className = 'toolnote';
      note.innerHTML = `<summary>调用了 ${uniq.join('、')} 共 ${usedTools.length} 次</summary>`
        + `<div class="toolnote__body">${escapeHtml(usedTools.join(' · '))}</div>`;
      el?.parentElement?.insertBefore(note, el);
    }
    msHistPush(sid, 'assistant', acc);
  } catch (e) {
    if (pending) { clearTimeout(pending); pending = 0; }
    /* 已经收到一半就留着，别把人的答案整段抹掉 */
    if (acc.trim()) { paint(); msHistPush(sid, 'assistant', acc); return; }
    ai?.remove();
    pushMsg('is-err', '直连失败：' + (e instanceof Error ? e.message : String(e)));
  }
}

async function say(): Promise<void> {
  const input = document.getElementById('say') as HTMLInputElement | null;
  const btn = document.getElementById('send') as HTMLButtonElement | null;
  const raw = (input?.value || '').trim();
  if (!raw || busy) return;
  const sid = ensureMsSession();
  const ctx = contextLine();
  const histBlock = msHistoryBlock(sid);
  const text = [histBlock, ctx, raw].filter(Boolean).join('\n');
  msHistPush(sid, 'user', raw);
  if (input) input.value = '';
  pushMsg('is-user', raw);
  busy = true;
  if (btn) btn.disabled = true;
  const ai = pushMsg('is-ai', '…');
  try {
    /* **默认用手机自己的 AI**（直连，工具读的是本地缓存的那份数据）。
       只有用户明确选了「用电脑的 AI」才转给电脑 —— 电脑那套能改库，但慢、还得在线。
       （用户 2026-12-08 确认：手机端要独立跑，不能因为电脑在线就偷偷换 AI） */
    const preferDesk = (() => {
      try { return localStorage.getItem('lk-ai-where') === 'desk'; } catch (e) { return false; }
    })();
    if (!preferDesk || !(await deskAlive())) {
      await sayDirect(raw, ctx, ai);
      return;
    }
    const res = await api('/api/say', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      /* 历史已经在正文里带过去了，这边**不传 session** —— 免得电脑把它当自己的会话串进主会话 */
      body: JSON.stringify({ text, session: '' }),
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
    /* 电脑那一轮回来的正文也记进手机会话（不然下次拼历史就断了） */
    const reply = (ai?.textContent || '').trim();
    if (reply && reply !== '…') msHistPush(sid, 'assistant', reply);
    busy = false;
    if (btn) btn.disabled = false;
  }
}

/** 「改了什么」卡：逐条列出来，底下给一个"撤回这一轮"。
 *  这不是装饰 —— 手机上看不见改动就不敢让它动手，所以这张卡是信任的凭据。 */
function paintSessionName(): void {
  /* 手机会话的名字以本地那份为准（刷新后 sessionName 变量是空的，但列表里有） */
  if (isMsId(sessionId)) {
    const hit = msList().find((x) => x.id === sessionId);
    if (hit) sessionName = hit.name;
  }
  const el = document.getElementById('sname');
  if (el) el.textContent = sessionName || '手机会话';
}

/* ── 会话抽屉（第二百零二轮）──
   在 AI 抽屉里再滑一层出来：切会话不离开当前界面，关掉就回到刚才那段对话。
   每行右边一个「⋯」，重命名 / 复制 / 删除都在里面；电脑那份也能看到，但不能删（那是人家的）。 */
function closeSessMenu(): void {
  document.querySelectorAll('.smenu').forEach((m) => m.remove());
}

function openSessMenu(anchor: HTMLElement, id: string, name: string, mine: boolean): void {
  closeSessMenu();
  const r = anchor.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'smenu';
  el.innerHTML = `
    <button data-act="rename">重命名</button>
    <button data-act="copy">复制一份</button>
    ${mine ? '<button data-act="del" class="is-danger">删除</button>' : ''}`;
  document.body.appendChild(el);
  /* 贴住三个点往下展开，右边不越界 */
  const w = el.offsetWidth || 128;
  el.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
  el.style.top = r.bottom + 6 + 'px';
  el.querySelectorAll<HTMLElement>('button').forEach((b) => {
    b.addEventListener('click', () => {
      closeSessMenu();
      const act = b.dataset.act;
      if (act === 'rename') {
        const n = window.prompt('改个名字', name);
        if (!n) return;
        if (mine) {
          msRename(id, n);
          if (id === sessionId) { sessionName = n; paintSessionName(); }
          renderSessDrawer();
        } else {
          void api('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: { kind: 'rename', id, name: n } }) })
            .then(() => renderSessDrawer());
        }
        return;
      }
      if (act === 'copy') {
        /* 复制的是这段对话本身；电脑那份的正文不在这边，只能复制个空壳 */
        const all = msHist();
        const src = mine ? (all[id] || []) : [];
        const s = msNew(name + ' 副本');
        if (src.length) {
          all[s.id] = JSON.parse(JSON.stringify(src));
          try { localStorage.setItem(MS_HIST, JSON.stringify(all)); } catch (e) { /* 满 */ }
        }
        const list = msList();
        const hit = list.find((x) => x.id === s.id);
        if (hit) { hit.count = src.length; msSaveList(list); }
        renderSessDrawer();
        return;
      }
      if (act === 'del') {
        if (!window.confirm(`删掉「${name}」？这段对话就没了。`)) return;
        msSaveList(msList().filter((x) => x.id !== id));
        const all = msHist();
        delete all[id];
        try { localStorage.setItem(MS_HIST, JSON.stringify(all)); } catch (e) { /* 满 */ }
        if (id === sessionId) {
          const rest = msList()[0];
          if (rest) { sessionId = rest.id; sessionName = rest.name; }
          else { const s = msNew('手机会话'); sessionId = s.id; sessionName = s.name; }
          try { localStorage.setItem('lk-session', sessionId); } catch (e) { /* 无痕 */ }
          paintSessionName();
          /* ⚠️ 这里原来漏了重画 —— 删掉当前会话后 `#msgs` 还挂着刚删那段的内容，
             看着就像「删了但记录还在」。删的是当前这段，界面必须跟着换。 */
          renderMsgs();
        }
        renderSessDrawer();
      }
    });
  });
  setTimeout(() => {
    const off = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement;
      if (!t.closest('.smenu') && !t.closest('.srow__dots')) {
        closeSessMenu();
        document.removeEventListener('click', off);
      }
    };
    document.addEventListener('click', off);
  }, 0);
}

function bindSessRows(pane: HTMLElement): void {
  pane.querySelectorAll<HTMLElement>('.srow').forEach((r) => {
    if (r.dataset.bound) return;
    r.dataset.bound = '1';
    r.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('.srow__dots')) return;
      sessionId = r.dataset.id || '';
      sessionName = r.querySelector('.srow__name')?.textContent?.replace(/ ·$/, '') || '会话';
      try { localStorage.setItem('lk-session', sessionId); } catch (e) { /* 无痕 */ }
      paintSessionName();
      closeSessDrawer();
      renderMsgs();    /* 切了会话就把那一段画出来（历史各在各的，不会串） */
    });
  });
  pane.querySelectorAll<HTMLElement>('.srow__dots').forEach((b) => {
    if (b.dataset.bound) return;
    b.dataset.bound = '1';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openSessMenu(b, String(b.dataset.dots), String(b.dataset.nm), b.dataset.mine === '1');
    });
  });
}

function renderSessDrawer(): void {
  const pane = document.getElementById('sdpane');
  if (!pane) return;
  const row = (x: MsSession, mineFlag: boolean): string => `
    <div class="srow${x.id === sessionId ? ' is-cur' : ''}" data-id="${escapeHtml(x.id)}">
      <span class="srow__main">
        <span class="srow__name">${escapeHtml(x.name)}</span>
        ${mineFlag ? '' : '<span class="sess-tag">电脑</span>'}
      </span>
      <span class="srow__n">${x.count}</span>
      <button class="srow__dots" data-dots="${escapeHtml(x.id)}" data-nm="${escapeHtml(x.name)}" data-mine="${mineFlag ? 1 : 0}">⋯</button>
    </div>`;

  const mine = msList();
  pane.innerHTML = mine.length ? mine.map((x) => row(x, true)).join('') : '<div class="empty">还没有手机会话</div>';
  bindSessRows(pane);

  /* 电脑那份：连得上才显示，标「电脑」，不给删 */
  void (async () => {
    if (!(await deskAlive())) return;
    try {
      const res = await api('/api/sessions');
      const data = await res.json();
      const theirs: MsSession[] = ((data && data.sessions) || []).map((x: any) => ({ id: String(x.id), name: String(x.name), count: Number(x.count) || 0 }));
      if (!theirs.length) return;
      /* 不插分隔行 —— 每行那个「电脑」标签已经说明来历了（第二百零八轮） */
      pane.insertAdjacentHTML('beforeend', theirs.map((x) => row(x, false)).join(''));
      bindSessRows(pane);
    } catch (e) { /* 读不到就算了 */ }
  })();
}

function closeSessDrawer(): void {
  document.getElementById('sdrawer')?.classList.remove('is-on');
  document.getElementById('smask')?.classList.remove('is-on');
  closeSessMenu();
}

function openSessDrawer(): void {
  const d = document.getElementById('sdrawer');
  if (!d) return;
  d.classList.add('is-on');
  document.getElementById('smask')?.classList.add('is-on');
  if (!msList().length) msNew('手机会话');   /* 第一次进来自动建一格，不然列表里没有「我的」 */
  renderSessDrawer();
  const nd = document.getElementById('sdnew');
  if (nd) {
    nd.onclick = () => {
      const name = window.prompt('新会话叫什么', '新会话');
      if (!name) return;
      const s = msNew(name);
      sessionId = s.id;
      sessionName = s.name;
      try { localStorage.setItem('lk-session', sessionId); } catch (e) { /* 无痕 */ }
      paintSessionName();
      renderSessDrawer();
    };
  }
  const cl = document.getElementById('sdclose');
  if (cl) cl.onclick = () => closeSessDrawer();
  const mask = document.getElementById('smask');
  if (mask) mask.onclick = () => closeSessDrawer();
}

/** AI 的一段回复 → HTML（第二百零六轮：原来只做了 escape + 双链，`**`/`##`/列表全是原文）。
 *  先 escape 再交给 markdown：正文里的 HTML 不会被当标签执行；
 *  渲染完再处理 `[[双链]]`，命中的做可点跳转，不命中的留成淡色文字。 */
function renderAi(text: string): string {
  const normalized = String(text || '').replace(/^(#{1,6})([^\s#])/gm, '$1 $2');
  /* 不要在这里再套 escapeHtml：html:false 的 markdown-it 自己就会把 HTML 标签转义，
     手动转义反而会把 `>` `&` 变成实体，引用块和表格全废。 */
  const html = md.render(normalized).replace(/\*\*([^*<>\n]+?)\*\*/g, '<strong>$1</strong>');
  return html.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => {
    const nm = a.trim();
    const label = escapeHtml(b || a);
    if (!findByName(nm)) return `<span class="wl is-dead">${label}</span>`;
    return `<a class="wl" data-nm="${escapeHtml(nm)}">${label}</a>`;
  });
}

/** 把 AI 气泡里的双链接上点击（回复里也能直接翻过去） */
function bindAiLinks(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('.wl[data-nm]').forEach((a) => {
    if (a.dataset.bound) return;
    a.dataset.bound = '1';
    a.addEventListener('click', () => {
      const target = findByName(a.dataset.nm || '');
      if (!target) return;
      closeChat();
      openDoc(target);
    });
  });
}

/** 把当前手机会话的历史画回气泡区（第二百零七轮：刷新后原来是一片空白）。
 *  只吃 localStorage 里那份，电脑那边的历史不往这边拉 —— 两边本来就是分开的。 */
function renderMsgs(): void {
  const box = document.getElementById('msgs');
  if (!box) return;
  box.innerHTML = '';
  const arr = (msHist()[sessionId] || []);
  for (const m of arr) {
    if (m.role === 'user') { pushMsg('is-user', m.content); continue; }
    if (m.role === 'tools') {
      /* 工具调用那行小字（切屏回来也要在） */
      const note = document.createElement('div');
      note.className = 'toolnote toolnote--plain';
      note.textContent = m.content;
      box.appendChild(note);
      continue;
    }
    const clean = stripToolNoise(m.content);
    if (!clean.trim()) continue;
    const el = pushMsg('is-ai', '');
    if (el) { el.classList.add('doc'); el.innerHTML = renderAi(clean); bindAiLinks(el); }
  }
  box.scrollTop = box.scrollHeight;
}

/** 等这块容器滚停（或它压根不用滚）再干下一件事。
 *  smooth 滚动是异步的，一插入就开始呼吸的话，人只来得及看见一次（第二百一十二轮）。 */
function afterScrollSettled(el: HTMLElement, cb: () => void): void {
  let fired = false;
  let timer = 0;
  const fire = () => {
    if (fired) return;
    fired = true;
    clearTimeout(timer);
    el.removeEventListener('scroll', onScroll);
    cb();
  };
  const onScroll = () => {
    clearTimeout(timer);
    timer = window.setTimeout(fire, 140);   /* 140ms 没再动 = 停了 */
  };
  el.addEventListener('scroll', onScroll, { passive: true });
  window.setTimeout(fire, 1200);            /* 兜底：怎么都不动就在 1.2s 后播 */
}

/** 在正文里找到这个词，卷到屏幕中间，滚停之后再呼吸两下。 */
function highlightIn(root: HTMLElement, word: string): void {
  const w = word.trim();
  if (!w) return;
  const lower = w.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n: Node | null = walker.nextNode();
  while (n) {
    const t = n as Text;
    const v = t.nodeValue || '';
    const i = v.toLowerCase().indexOf(lower);
    if (i >= 0) {
      const before = document.createTextNode(v.slice(0, i));
      const mark = document.createElement('mark');
      mark.textContent = v.slice(i, i + w.length);   /* 先不上 pulse 类：等滚到位再呼吸 */
      const after = document.createTextNode(v.slice(i + w.length));
      t.parentNode?.replaceChild(before, t);
      before.after(mark);
      mark.after(after);
      mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const scroller = (document.querySelector('#sheet .sheet__body') as HTMLElement | null) || root;
      afterScrollSettled(scroller, () => {
        mark.classList.add('pulse');
        /* 动画播完把类摘掉，下次再进来还能重新播 */
        window.setTimeout(() => mark.classList.remove('pulse'), 1800);
      });
      return;
    }
    n = walker.nextNode();
  }
}

function renderChanges(payload: { id?: string; list?: { text: string; action: string }[] }): void {
  const box = document.getElementById('msgs');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'msg is-card';
  const list = (payload.list || []).slice(0, 12);
  el.innerHTML = `<div class="card__t">改了 ${list.length} 处</div>`
    + list.map((x) => `<div class="card__row"><span class="dot dot--${escapeHtml(x.action)}"></span>${escapeHtml(x.text)}</div>`).join('')
    + '<button class="plain card__undo">撤回这一轮</button>';
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  const btn = el.querySelector('.card__undo') as HTMLButtonElement;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '撤回中…';
    try {
      const res = await api('/api/undo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: payload.id }),
      });
      const r = await res.json();
      if (r && r.ok) {
        btn.textContent = '已撤回';
        el.classList.add('is-done');
      } else {
        btn.textContent = '撤不回';
        pushMsg('is-err', (r && r.error) || '撤回失败');
      }
    } catch (e) {
      btn.textContent = '撤不回';
      pushMsg('is-err', e instanceof Error ? e.message : String(e));
    }
  });
}

function onEvent(ev: string, data: string, ai: HTMLElement | null): void {
  let payload: any = {};
  try { payload = JSON.parse(data || '{}'); } catch (e) { return; }
  if (ev === 'note') {
    /* 桌面那一轮的过程提示（"正在思考 / 用哪个模型"）在手机上是噪音 —— 只在出错时才显示 */
    if (payload.error && payload.text) pushMsg('is-note', payload.text);
    return;
  }
  if (ev === 'msg') {
    const html = renderAi(payload.text || '');
    const el = ai || pushMsg('is-ai', '');
    if (el) {
      el.classList.add('doc');       /* 借用正文那套排版（标题/列表/引用/代码） */
      el.innerHTML = html;
      bindAiLinks(el);
    }
    return;
  }
  if (ev === 'changes') { renderChanges(payload); return; }
  /* 第一百九十五轮：AI 用 open_entity 工具带我们去看某一条 —— 直接把那条翻出来 */
  if (ev === 'navigate') {
    const target = findByName(String(payload.name || ''));
    if (target) {
      const w = codexWorld();
      /* 跨世界跳：先把 folder 落到那条所在的世界，列表才不会错位 */
      const owner = (state?.worlds ?? []).find((x) => x.entries.some((e) => e.id === target.id));
      if (owner && owner.name !== w) { folder = owner.name; query = ''; renderView(); }
      openDoc(target);
      (document.getElementById('chat') as HTMLElement)?.classList.remove('is-on');
    }
    return;
  }
  if (ev === 'error') { ai?.remove(); pushMsg('is-err', payload.message || '出错了'); return; }
  if (ev === 'done') {
    /* 只在「还是那个 … 占位」时才删 —— 已经有正文的就留着 */
    const t = (ai?.textContent || '').trim();
    if (ai && (!t || t === '…' || t === '...')) ai.remove();
  }
}

/* 进来就拉一次；回到前台再拉一次，别让人看着旧数据改东西 */
void (async () => {
  if (!token()) { renderLogin(); return; }
  try { await load(true); } catch (e) { renderLogin(); }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void load(true);
  });
})();
