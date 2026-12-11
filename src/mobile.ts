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
import * as idb from './mobile/idb';
import { forceSimulation, forceLink, forceManyBody, forceCollide, forceCenter } from 'd3-force';

/** 正文渲染器。复用灵框桌面那份依赖（package.json 里已有 markdown-it），不另引库。 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

/* ── 数据来源（离线版第一块，2026-12-07）──
   默认还是 http（读桌面那份索引）。带 `?src=local` 或上次选过 → 走本地：
   用户在浏览器里选一次 vault 文件夹，这边把 md 文本收进来，用 parseVault 现算 State。
   ⚠️ 只是**先让解析路径能跑通**；真到 Capacitor 里会换成 Filesystem API，
      拿到的东西还是同一种 {path, text}，上层一行不改。 */
const SRC_KEY = 'lk-src';
/** 离线资料（第三百三十七轮）：导入一次就存进 IndexedDB，冷启动直接读，不再让人重选文件夹。
 *  `{ at, files:[{path,text}] }` —— 就是 `parseVault` 吃的那种形状，换 Capacitor 的 Filesystem 也一样。 */
const VAULT_KEY = 'lk-vault-files';
let localFiles: LocalFile[] | null = null;

function loadVaultSnapshot(): { at: number; files: LocalFile[] } | null {
  const v = idb.get<{ at: number; files: LocalFile[] }>(VAULT_KEY);
  return v && Array.isArray(v.files) && v.files.length ? v : null;
}

async function saveVaultSnapshot(files: LocalFile[]): Promise<void> {
  await idb.put(VAULT_KEY, { at: Date.now(), files });
}

/** 冷启动时把离线资料灌进内存（IndexedDB 里没有就返回 false，让上层去问人） */
async function hydrateVault(): Promise<boolean> {
  await hydratePhoneStore();            /* 索引（手机那份 / 基线）先灌进来 */
  const snap = loadVaultSnapshot();
  if (!snap) return false;
  localFiles = snap.files;
  return true;
}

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
/** 地图元数据（第三百一十五轮）：主进程 `/api/state` 顺手带的，只有名字/尺寸/标记/区域名。
 *  ⚠️ 不含 SVG path、整条轨迹 —— 手机用不上，白占地方。 */
interface MapMeta {
  id: string;
  name: string;
  width: number;
  height: number;
  markers: { label: string; x: number; y: number; entityId?: string }[];
  regions: { name: string; fill?: string; cx?: number; cy?: number; points?: [number, number][] }[];
  lines?: { kind?: string; points: [number, number][] }[];
  paths: { points: number }[];
  terrain?: { style?: string; form?: string; seed?: number };
}

interface World { name: string; entries: Entry[]; maps?: MapMeta[] }
interface State { ok: boolean; generatedAt: number; worlds: World[]; theme?: string }
interface GraphNode { id: string; name: string; kind: string; type?: string; timeline?: string; year?: number; degree: number }
interface Graph { nodes: GraphNode[]; edges: { from: string; to: string }[] }

const TOKEN_KEY = 'lk-token';
const THEME_KEY = 'lk-theme';
/** 第三百三十二轮：手机可以自己选风格了 ——
 *  `lk-theme-mode`：auto = 跟电脑一样（默认）/ manual = 按手机上选的；
 *  `lk-theme-custom`：`{ base: 'night'|'paper'|'slate'|'warm', accent: '#a8c96e' }`，主色自定义。 */
const THEME_MODE_KEY = 'lk-theme-mode';
const THEME_CUSTOM_KEY = 'lk-theme-custom';
/** 字号（第三百三十三轮）：整页按 zoom 缩放 —— 界面上全是 px，改 root font-size 不会生效。 */
const FS_KEY = 'lk-fs';
/** 搜索历史 / 收藏（第三百三十四轮） */
const QHIST_KEY = 'lk-q-hist';
const FAV_KEY = 'lk-fav';
const FS_LEVELS: { id: string; label: string; zoom: number }[] = [
  { id: 's', label: '小一点', zoom: 0.92 },
  { id: 'm', label: '标准', zoom: 1 },
  { id: 'l', label: '大一点', zoom: 1.08 },
  { id: 'xl', label: '更大', zoom: 1.16 },
];

function fsLevel(): string {
  try { return localStorage.getItem(FS_KEY) || 'm'; } catch (e) { return 'm'; }
}

function applyFontScale(): void {
  const lv = FS_LEVELS.find((x) => x.id === fsLevel()) || FS_LEVELS[1];
  document.documentElement.style.setProperty('--ui-zoom', String(lv.zoom));
}

const THEME_PRESETS: { id: string; label: string }[] = [
  { id: 'auto', label: '跟随电脑' },
  { id: 'night', label: '夜读（深底）' },
  { id: 'paper', label: '纸页（暖浅）' },
  { id: 'slate', label: '石板（冷浅）' },
  { id: 'warm', label: '暖灰（默认色）' },
  { id: 'custom', label: '自定义主色…' },
];

/** 几个顺眼的备选主色（都能跟深/浅底搭） */
const ACCENT_SWATCHES = ['#a8c96e', '#7ec8a6', '#7fb2e5', '#c79bea', '#e5a07a', '#e5c86a', '#d98b9c', '#9ad1d4'];

function themeMode(): 'auto' | 'manual' {
  try { return localStorage.getItem(THEME_MODE_KEY) === 'manual' ? 'manual' : 'auto'; } catch (e) { return 'auto'; }
}

function customTheme(): { base: string; accent: string } | null {
  try {
    const raw = localStorage.getItem(THEME_CUSTOM_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw) as { base?: string; accent?: string };
    if (!o || !o.accent) return null;
    return { base: o.base || 'night', accent: o.accent };
  } catch (e) { return null; }
}

/** 主色亮就给深色字、暗就给亮色字（保证胶囊上的字看得清） */
function onColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#191a12';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? '#191a12' : '#f4f3ee';
}

/** 把自定义主色写成 :root 上的内联变量（其它色仍由 data-theme 决定） */
function paintAccent(accent: string | null): void {
  const root = document.documentElement;
  if (!accent) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-on');
    root.style.removeProperty('--accent-ink');
    return;
  }
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-on', onColor(accent));
  /* 正文里用主色强调时的"可读版"：亮底上用更深一档，深底上就用主色本身 */
  const dark = document.documentElement.dataset.theme !== 'paper' && document.documentElement.dataset.theme !== 'slate';
  root.style.setProperty('--accent-ink', dark ? accent : shade(accent, -0.25));
}

function shade(hex: string, k: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (v: number): number => Math.max(0, Math.min(255, Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  const r = f((n >> 16) & 255).toString(16).padStart(2, '0');
  const g = f((n >> 8) & 255).toString(16).padStart(2, '0');
  const b = f(n & 255).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

/** 主题跟桌面走（默认）；手机上手动选过就按手机的；自定义只换主色、底色仍按选的那套。 */
function applyTheme(id?: string): void {
  const mode = themeMode();
  const custom = customTheme();
  /* 手动档：localStorage 的 lk-theme 就是用户选的那套（custom 时是底色那套） */
  const manual = (() => { try { return localStorage.getItem(THEME_KEY) || 'night'; } catch (e) { return 'night'; } })();
  const t = custom ? custom.base : (mode === 'manual' ? manual : (id || manual || 'night'));
  if (t === 'warm') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* 记不住就记不住 */ }
  paintAccent(custom ? custom.accent : null);
}
applyTheme();
applyFontScale();
const app = document.getElementById('app') as HTMLElement;

function token(): string {
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) { try { localStorage.setItem(TOKEN_KEY, fromUrl); } catch (e) { /* 无痕模式 */ } }
  return fromUrl || (() => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } })();
}

/* 打包成 APK 之后页面跑在 `http://localhost`（Capacitor 本地壳），同源下**没有** /api/* ——
   所以要能配一个"电脑的地址"（例如 `http://192.168.1.5:8789`）。浏览器里跑就留空（同源）。
   地址和 token 一起存：`lk-api-base` / `lk-token`（token 沿用原来的键）。 */
const API_BASE_KEY = 'lk-api-base';

function apiBase(): string {
  try { return (localStorage.getItem(API_BASE_KEY) || '').replace(/\/+$/, ''); } catch (e) { return ''; }
}

function isLocalShell(): boolean {
  /* Capacitor 的 WebView：origin 是 http://localhost 或 capacitor://localhost，且没有 :8789 这种端口语义 */
  const h = location.hostname;
  return (h === 'localhost' || h === '127.0.0.1') && !/^\d+$/.test(location.port) && location.port !== '8789';
}

function api(path: string, init: RequestInit = {}): Promise<Response> {
  const t = token();
  const base = apiBase();
  const url = base && path.startsWith('/') ? base + path : path;
  return fetch(url, { ...init, headers: { ...(init.headers || {}), 'x-lk-token': t } });
}

/* ── 直连模型供应商（不是打电脑）──
   **不走原生 HTTP**：DeepSeek 的接口本来就放行跨域（预检回 access-control-allow-origin 就是 WebView 的
   `http://localhost`），所以普通 fetch 就能用。第三百七十一轮改成 CapacitorHttp 反而把请求吊死
   （插件开关、原生挂起，全是在给"卡住"这个症状找麻烦）。唯一要保留的是**超时**。 */
export interface SimpleRes {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

function providerFetch(url: string, init: RequestInit = {}): Promise<SimpleRes> {
  return timedFetch(url, init, 60000);
}
/** 兜底的普通 fetch 也要有尽头：超时就抛错，别让界面一直吊着。 */
async function timedFetch(url: string, init: RequestInit = {}, ms = 60000): Promise<SimpleRes> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal }) as unknown as SimpleRes;
  } finally {
    window.clearTimeout(timer);
  }
}

/* ── AI 设置（第一百九十六轮）──
   手机离线跑 AI 要自己有一份配置（电脑不在的时候没人替它转发）。
   存在 localStorage：供应商 / Base URL / Key / 模型名。现在先只存，真正直连等下一步接。 */
interface AiCfg {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 能不能读图：true / false / 不给 = 按模型名自动猜（第三百二十八轮） */
  vision?: boolean;
}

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
    <div class="sheet__head"><h2>设置</h2><button class="plain" id="cfclose">关闭</button></div>
    <div class="sheet__body">
      <div class="cfgrow">
        <label class="cfglab">风格</label>
        <div class="bar-picker" id="cftheme"></div>
        <div class="bar-picker" id="cffs" style="margin-top:8px"></div>
        <div id="cfcustom" style="display:none">
          <div class="swatches" id="cfswatches"></div>
          <div style="display:flex;align-items:center;gap:8px;margin-top:8px">
            <input type="color" id="cfaccent" value="${escapeHtml(customTheme()?.accent || '#a8c96e')}" />
            <button class="plain cfgmini" id="cfaccentreset">恢复默认主色</button>
          </div>
          <p class="cfghint" style="margin:6px 0 0">底色跟着上面选的那套走，这里只换强调色（按钮/选中/标记）。</p>
        </div>
      </div>
      ${isLocalShell() || apiBase() ? `<div class="cfgrow">
        <label class="cfglab">电脑地址</label>
        <input id="cfbaseurl" class="cfgin" value="${escapeHtml(apiBase())}" placeholder="http://192.168.1.5:8789" autocapitalize="off" />
        <input id="cftoken" class="cfgin" value="${escapeHtml(token())}" placeholder="配对码（也可以把整条地址带 ?t= 粘到上面）" autocapitalize="off" />
        <p class="cfghint" style="margin:0">打包版（APK）里连电脑用；浏览器里跑留空就是同源。</p>
      </div>` : ''}
      <div class="cfgrow">
        <label class="cfglab">供应商</label>
        <div class="bar-picker" id="cfprov"></div>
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
        <div class="bar-picker" id="cfmodel"></div>
        <button class="plain cfgmini" id="cfreload">重新获取列表</button>
      </div>
      <div class="cfgrow">
        <label class="cfglab">用谁的 AI</label>
        <div class="bar-picker" id="cfwhere"></div>
      </div>
      <div class="cfgrow">
        <label class="cfglab">能不能读图</label>
        <div class="bar-picker" id="cfvision"></div>
        <p class="cfghint" style="margin:0">发图片时用；「自动」是按模型名猜，猜错了就手动选。</p>
      </div>
      <p class="cfghint">只存在这台设备上，不会同步到别处。拍照/换设备要重填。</p>
      <div class="cfgrow">
        <label class="cfglab">离线资料</label>
        <p class="cfghint" id="cfvaultmsg" style="margin:0">${(() => {
          const snap = loadVaultSnapshot();
          if (!snap) return '还没导入。导入一次就能离线看（冷启动不用再选文件夹）。';
          const d = new Date(snap.at);
          const pad = (n: number): string => String(n).padStart(2, '0');
          return `已存 ${snap.files.length} 个 md（${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} 导入）`;
        })()}</p>
        <button class="plain cfgmini" id="cfvaultset">${wantLocal() ? '重新导入…' : '导入一个 vault 文件夹'}</button>
        ${wantLocal() ? '<button class="plain cfgmini" id="cfvaultoff">改回跟电脑一致</button>' : ''}
      </div>
      <div class="cfgrow">
        <label class="cfglab">备份</label>
        <button class="plain cfgmini" id="cfexport">导出手机这份（.json）</button>
        <button class="plain cfgmini" id="cfimport">从文件恢复</button>
        <p class="cfghint" id="cfbakmsg" style="margin:0">导出的是手机这一份（含条目 + 地图标记），换机/重装前存一份。</p>
      </div>
      ${hasOwnState() ? `<div class="cfgrow">
        <label class="cfglab">手机上的数据</label>
        <p class="cfghint" style="margin:0">AI 在手机上改过东西，所以这份是手机自己的（不影响电脑那份）。</p>
        <button class="plain cfgmini" id="cfown">丢掉这份，重新跟电脑对齐</button>
      </div>` : ''}
      <div class="cfgrow">
        <label class="cfglab">对账（手机 ↔ 电脑）</label>
        <div id="recon"><p class="cfghint" style="margin:0">正在看两边……</p></div>
      </div>
      <button class="plain cfgbtn" id="cfsave">保存</button>
      <p class="cfghint" id="cfmsg"></p>
    </div>`;
  pk.classList.add('is-on');
  const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  /* 当前选中的模型（picker 是自绘的，得自己拿住这个值） */
  let curModel = c.model || '';
  let curProv = c.provider || Object.keys(PRESETS)[0];
  /** 「手动输入」在列表里用的哨兵值（不能和真模型名撞车） */
  const MANUAL = '__lk_manual__';   /* 不能含 NUL：那种字节写进 data-* 会被浏览器换成 U+FFFD */
  /** 用 Key 去拉模型列表（OpenAI 兼容的 GET /models）。回来之前先放当前值。 */
  const fillModels = (list: string[], keep: string) => {
    const host = q<HTMLElement>('cfmodel');
    const all = keep && !list.includes(keep) ? [keep, ...list] : list;
    curModel = keep || all[0] || '';
    /* 列表最后永远挂一条「手动输入…」：app 的 WebView 里拉不到 /models 时（跨域被挡），
       这是唯一能换模型的路 —— 不能只剩拉回来那几个（第三百七十一轮）。 */
    const items = all.map((m) => ({ value: m, label: m }));
    items.push({
      value: MANUAL,
      label: all.length ? '手动输入模型名…' : '手动输入模型名（填了 Key 也能拉列表）',
    });
    mountPicker(host, items, curModel || MANUAL, (v) => {
      if (v !== MANUAL) { curModel = v; return; }
      askText('模型名', curModel, (name) => {
        const nm = name.trim();
        if (!nm) return;
        fillModels(all, nm);
      }, '例如 deepseek-chat');
    });
  };
  fillModels(c.model ? [c.model] : [], c.model);

  const provNames = Object.keys(PRESETS);
  mountPicker(
    q<HTMLElement>('cfprov'),
    provNames.map((k) => ({ value: k, label: k })),
    curProv,
    (v) => {
      curProv = v;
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
  /* 风格：跟随电脑 / 预设 / 自定义主色 */
  const curCustom = customTheme();
  const mode = themeMode();
  const themeVal = curCustom ? 'custom' : (mode === 'manual' ? ((() => { try { return localStorage.getItem(THEME_KEY) || 'night'; } catch (e) { return 'night'; } })()) : 'auto');
  const swatchHost = q<HTMLElement>('cfswatches');
  const customRow = q<HTMLElement>('cfcustom');
  const accentInput = q<HTMLInputElement>('cfaccent');
  const paintRow = (v: string): void => {
    /* 自定义时露色板；选「自定义」但还没存过颜色，就先用当前主色 */
    if (customRow) customRow.style.display = v === 'custom' ? 'block' : 'none';
  };
  if (swatchHost) {
    swatchHost.innerHTML = ACCENT_SWATCHES.map((c) => `<button class="sw" data-c="${c}" style="background:${c}"></button>`).join('');
    swatchHost.querySelectorAll<HTMLElement>('.sw').forEach((b) => {
      b.addEventListener('click', () => {
        const c = b.dataset.c || '#a8c96e';
        if (accentInput) accentInput.value = c;
        saveCustom(c);
      });
    });
  }
  const saveCustom = (accent: string): void => {
    const base = (() => { try { return localStorage.getItem(THEME_KEY) || 'night'; } catch (e) { return 'night'; } })();
    const base2 = base === 'custom' || !base ? 'night' : base;
    try { localStorage.setItem(THEME_CUSTOM_KEY, JSON.stringify({ base: base2, accent })); } catch (e) { /* 无痕 */ }
    applyTheme();
  };
  if (accentInput) accentInput.addEventListener('input', () => saveCustom(accentInput.value || '#a8c96e'));
  q<HTMLElement>('cfaccentreset')?.addEventListener('click', () => {
    try { localStorage.removeItem(THEME_CUSTOM_KEY); } catch (e) { /* 算了 */ }
    applyTheme();
    if (accentInput) accentInput.value = '#a8c96e';
    paintRow(customTheme() ? 'custom' : 'auto');
  });
  mountPicker(
    q<HTMLElement>('cftheme'),
    THEME_PRESETS.map((x) => ({ value: x.id, label: x.label })),
    themeVal,
    (v) => {
      if (v === 'custom') {
        /* 进自定义：先记下"跟随/预设"当前用的底色，再存一份自定义 */
        const base = (() => { try { const t = localStorage.getItem(THEME_KEY) || 'night'; return t === 'custom' ? 'night' : t; } catch (e) { return 'night'; } })();
        try { localStorage.setItem(THEME_MODE_KEY, 'manual'); } catch (e) { /* 无痕 */ }
        try { localStorage.setItem(THEME_CUSTOM_KEY, JSON.stringify({ base, accent: (accentInput && accentInput.value) || '#a8c96e' })); } catch (e) { /* 无痕 */ }
        applyTheme();
      } else {
        try { localStorage.removeItem(THEME_CUSTOM_KEY); } catch (e) { /* 算了 */ }
        if (v === 'auto') { try { localStorage.setItem(THEME_MODE_KEY, 'auto'); } catch (e) { /* 无痕 */ } }
        else { try { localStorage.setItem(THEME_MODE_KEY, 'manual'); localStorage.setItem(THEME_KEY, v); } catch (e) { /* 无痕 */ } }
        applyTheme();
      }
      paintRow(v);
      /* mountPicker 只负责弹列表，按钮上的字得自己换 */
      const btn = document.querySelector('#cftheme .col-picker');
      const lab = THEME_PRESETS.find((x) => x.id === v)?.label || v;
      if (btn) btn.innerHTML = `${escapeHtml(lab)}<span class="col-picker__caret">▾</span>`;
    },
  );
  paintRow(themeVal);

  /* 字号：小 / 标准 / 大 / 更大（整页缩放） */
  mountPicker(
    q<HTMLElement>('cffs'),
    FS_LEVELS.map((x) => ({ value: x.id, label: x.label })),
    fsLevel(),
    (v) => {
      try { localStorage.setItem(FS_KEY, v); } catch (e) { /* 无痕 */ }
      applyFontScale();
      const btn = document.querySelector('#cffs .col-picker');
      const lab = FS_LEVELS.find((x) => x.id === v)?.label || v;
      if (btn) btn.innerHTML = `${escapeHtml(lab)}<span class="col-picker__caret">▾</span>`;
    },
  );

  /* 能读图：自动 / 能 / 不能（存进 cfg.vision） */
  const visionVal = c.vision === true ? 'yes' : c.vision === false ? 'no' : 'auto';
  mountPicker(
    q<HTMLElement>('cfvision'),
    [
      { value: 'auto', label: '自动（按模型名猜）' },
      { value: 'yes', label: '能读图' },
      { value: 'no', label: '不能读图' },
    ],
    visionVal,
    (v) => {
      const cfgNow = loadCfg();
      if (v === 'auto') delete cfgNow.vision;
      else cfgNow.vision = v === 'yes';
      saveCfg(cfgNow);
    },
  );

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
      const res = await providerFetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } });
      if (!res.ok) { msg.textContent = `拉不到（HTTP ${res.status}）—— 有的服务不开放这个接口`; return; }
      const j = (await res.json()) as { data?: { id?: string }[] };
      const list = (j.data || []).map((x) => String(x.id || '')).filter(Boolean).sort();
      if (!list.length) { msg.textContent = '接口回来了但没有模型'; return; }
      fillModels(list, curModel || list[0]);
      msg.textContent = `拉到 ${list.length} 个模型`;
    } catch (e) {
      /* 浏览器直连多半是 CORS 挡的；套进 Capacitor 壳走原生 HTTP 就没这问题 */
      msg.textContent = '拉不到列表，手动填一个模型名吧';
    }
  };

  q<HTMLElement>('cfclose').onclick = () => pk.classList.remove('is-on');
  q<HTMLButtonElement>('cfreload').onclick = () => { void fetchModels(); };
  /* 填完 Key 一失焦就自动拉一次 */
  q<HTMLInputElement>('cfkey').onchange = () => { void fetchModels(); };
  q<HTMLElement>('cfsave').onclick = () => {
    /* 打包版：电脑地址 + 配对码（地址里带 ?t= 就顺手拆出来） */
    const baseEl = document.getElementById('cfbaseurl') as HTMLInputElement | null;
    const tokEl = document.getElementById('cftoken') as HTMLInputElement | null;
    if (baseEl) {
      let v = baseEl.value.trim();
      const m = /[?&]t=([^&\s]+)/.exec(v);
      if (m) {
        v = v.replace(/[?&]t=[^&\s]+/, '').replace(/\/+$/, '');
        if (tokEl) tokEl.value = m[1];
      }
      try { localStorage.setItem(API_BASE_KEY, v.replace(/\/+$/, '')); } catch (e) { /* 无痕 */ }
    }
    if (tokEl && tokEl.value.trim()) {
      try { localStorage.setItem(TOKEN_KEY, tokEl.value.trim()); } catch (e) { /* 无痕 */ }
    }
    const next: AiCfg = {
      /* picker 是自绘的，值在 curProv 里（原来读 div.value ⇒ 永远是 undefined） */
      provider: curProv,
      baseUrl: q<HTMLInputElement>('cfbase').value.trim(),
      apiKey: q<HTMLInputElement>('cfkey').value.trim(),
      model: curModel,
    };
    saveCfg(next);
    q<HTMLElement>('cfmsg').textContent = '存好了（' + (next.model || '没选模型') + '）';
  };
  /* 丢掉手机自己那份，回去跟电脑对齐（点两次确认，不用原生对话框） */
  const ownBtn = q<HTMLButtonElement>('cfown');
  if (ownBtn) {
    let armed = false;
    ownBtn.onclick = () => {
      if (!armed) {
        armed = true;
        ownBtn.textContent = '再点一次：手机上的改动会没';
        return;
      }
      dropOwnState();
      ownBtn.textContent = '已经丢掉，正在重新拉电脑那份…';
      void load(true);
      window.setTimeout(() => pk.classList.remove('is-on'), 700);
    };
  }
  /* 离线资料（第三百三十七轮）：选文件夹 → 存进 IndexedDB → 以后冷启动直接读 */
  document.getElementById('cfvaultset')?.addEventListener('click', () => {
    void pickVault().then(() => {
      const snap = loadVaultSnapshot();
      const msg = document.getElementById('cfvaultmsg');
      if (msg && snap) {
        msg.textContent = `已存 ${snap.files.length} 个 md —— 以后不连电脑也能看。`;
        localStorage.setItem(SRC_KEY, 'local');
      }
    });
  });
  document.getElementById('cfvaultoff')?.addEventListener('click', () => {
    try { localStorage.removeItem(SRC_KEY); } catch (e) { /* 算了 */ }
    localFiles = null;
    void idb.del(VAULT_KEY);
    pushMsg('is-note', '改回跟电脑一致：刷新后从电脑拉');
    void load(true);
  });

  /* 导出 / 恢复（第三百三十四轮） */
  const bakMsg = document.getElementById('cfbakmsg');
  const say2 = (t: string): void => { if (bakMsg) bakMsg.textContent = t; };
  document.getElementById('cfexport')?.addEventListener('click', () => {
    const st = loadOwnState() || state;
    if (!st) { say2('现在没有可导出的数据。'); return; }
    try {
      const payload = { app: 'lingkuang', v: 1, at: new Date().toISOString(), state: st };
      const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
      const a = document.createElement('a');
      const d = new Date();
      const pad = (n: number): string => String(n).padStart(2, '0');
      a.download = `灵框-手机-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
      a.href = URL.createObjectURL(blob);
      document.body.appendChild(a);
      a.click();
      window.setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      say2('已导出：' + a.download);
    } catch (e) { say2('导出失败：' + (e instanceof Error ? e.message : String(e))); }
  });
  document.getElementById('cfimport')?.addEventListener('click', () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0];
      inp.remove();
      if (!f) return;
      try {
        const raw = JSON.parse(await f.text()) as { state?: State } & Partial<State>;
        /* 兼容两种情况：我们导出的 `{app,v,at,state}`，或者别人直接给的 state */
        const st = (raw && raw.state ? raw.state : raw) as State;
        if (!st || !Array.isArray(st.worlds)) { say2('这个文件里没有世界观数据。'); return; }
        await idb.put(OWN_KEY, st);
        say2(`恢复好了：${st.worlds.length} 个世界、${st.worlds.reduce((n, w) => n + (w.entries || []).length, 0)} 条。`);
        void load(true);
      } catch (e) { say2('读不出来：' + (e instanceof Error ? e.message : String(e))); }
    });
    inp.click();
  });

  void renderRecon();
}

/* ── 对账（第三百一十三轮）──
   用户：对账放在设置页里，两边显示更新的地方，然后决定手机推电脑还是电脑推手机，
   或者让 AI 决定同步哪些数据。
   做法：手机这份第一次跟电脑分家时记下"基线"（`lk-phone-base-v1`），
   于是能算出**手机这边改了哪些**（手机 vs 基线）和**电脑那边改了哪些**（电脑 vs 基线），
   两边都改了的单独标出来 —— 而不是只说"两边不一样"。 */
interface ReconRow { id: string; name: string; tag: 'add' | 'change' | 'del'; kind?: 'entry' | 'marker' | 'shape' }

/** 对账按「世界 + 种类 + 名字」认人 —— **不能按 id**：
   手机上新建的条目 id 是本机生成的，推到电脑后电脑会分配自己的 uid，按 id 比会当成两条不同的东西。 */
function entryKey(world: string, kind: string, name: string): string {
  return `${world}\u0000${kind}\u0000${name}`;
}

function entryMapOf(s: State | null): Map<string, Entry & { world: string }> {
  const m = new Map<string, Entry & { world: string }>();
  for (const w of s?.worlds || []) {
    for (const e of w.entries || []) m.set(entryKey(w.name, e.kind || 'entity', e.name), { ...e, world: w.name });
  }
  return m;
}

/** 正文比对前先归一：电脑那边的 `text` 是"frontmatter 之后原样"（带 `#正文：` 那行），
    手机这边只有正文 —— 不比归一的话，推过去之后会显示成"两边都改过"。 */
function normDoc(t: string): string {
  return String(t || '').replace(/^\s*#正文[：:]\s*/, '').replace(/\r\n/g, '\n').trim();
}

function sameEntry(a: Entry, b: Entry): boolean {
  return a.name === b.name
    && normDoc(String(a.text || '')) === normDoc(String(b.text || ''))
    && (a.type || '') === (b.type || '')
    && (a.timeline || '') === (b.timeline || '')
    && (a.year ?? 0) === (b.year ?? 0);
}

/** 地图标记：按「世界 / 地图 / 标记名」认（标记本身没有 id 概念） */
function markedSet(s: State | null): Set<string> {
  const out = new Set<string>();
  for (const w of s?.worlds || []) {
    for (const m of w.maps || []) {
      for (const k of m.markers || []) out.add(`${w.name}\u0000${m.name}\u0000${k.label}`);
    }
  }
  return out;
}

/** base → cur 里多出来的标记 */
function diffMarkers(base: State | null, cur: State | null): ReconRow[] {
  const b = markedSet(base);
  const out: ReconRow[] = [];
  for (const w of cur?.worlds || []) {
    for (const m of w.maps || []) {
      for (const k of m.markers || []) {
        const key = `${w.name}\u0000${m.name}\u0000${k.label}`;
        if (!b.has(key)) out.push({ id: key, name: k.label, tag: 'add', kind: 'marker' });
      }
    }
  }
  return out;
}

/** 区域/线：签名 = 名字 + 点数 + 首尾点（点少、够判断"变没变"） */
function shapeMap(s: State | null): Map<string, { name: string; sig: string }> {
  const out = new Map<string, { name: string; sig: string }>();
  const sig = (pts: [number, number][] | undefined): string => {
    const a = pts || [];
    if (!a.length) return '0';
    const f = a[0];
    const l = a[a.length - 1];
    return `${a.length}:${f[0].toFixed(2)},${f[1].toFixed(2)}:${l[0].toFixed(2)},${l[1].toFixed(2)}`;
  };
  for (const w of s?.worlds || []) {
    for (const m of w.maps || []) {
      for (const r of m.regions || []) {
        out.set(`rg|${w.name}|${m.name}|${r.name}`, { name: r.name, sig: sig(r.points) });
      }
      for (let i = 0; i < (m.lines || []).length; i++) {
        const ln = (m.lines || [])[i];
        out.set(`ln|${w.name}|${m.name}|${sig(ln.points)}`, { name: `${ln.kind || '线'}${i + 1}`, sig: sig(ln.points) });
      }
    }
  }
  return out;
}

/** base → cur 里新增/改过的区域和线 */
function diffShapes(base: State | null, cur: State | null): ReconRow[] {
  const b = shapeMap(base);
  const out: ReconRow[] = [];
  for (const [key, v] of shapeMap(cur)) {
    const old = b.get(key);
    if (!old || old.sig !== v.sig) out.push({ id: key, name: v.name, tag: old ? 'change' : 'add', kind: 'shape' });
  }
  return out;
}

/** base → cur 的变化：新增 / 改过 / 删掉 */
function diffPair(base: Map<string, Entry>, cur: Map<string, Entry>): ReconRow[] {
  const out: ReconRow[] = [];
  for (const [id, e] of cur) {
    const b = base.get(id);
    if (!b) out.push({ id, name: e.name, tag: 'add' });
    else if (!sameEntry(e, b)) out.push({ id, name: e.name, tag: 'change' });
  }
  for (const [id, e] of base) if (!cur.has(id)) out.push({ id, name: e.name, tag: 'del' });
  return out;
}

function reconRowsHtml(rows: ReconRow[]): string {
  if (!rows.length) return '';
  const cap = rows.slice(0, 20);
  const more = rows.length > cap.length ? `<p class="cfghint" style="margin:4px 0 0">…还有 ${rows.length - cap.length} 条</p>` : '';
  const sign = { add: '+', change: '~', del: '−' } as const;
  return cap.map((r) => `<div class="recon-row"><span class="tag">${sign[r.tag]}</span><span class="nm">${escapeHtml(r.name)}${r.kind === 'marker' ? '<i class="recon-mark">标记</i>' : r.kind === 'shape' ? '<i class="recon-mark">区域/线</i>' : ''}</span></div>`).join('') + more;
}

/** 对账那一块最后一句回执（推完之后重画会把它冲掉，所以记在外面，重画时补回去） */
let reconNote = '';

/** 让 AI 决定"两边都改过"的每一条用哪边：把名字 + 两边正文的片段丢过去，它回 JSON。
 *  选手机的 → 一起推给电脑；选电脑的 → 拿电脑那份覆盖手机本地。 */
async function askAIRecon(btn: HTMLButtonElement): Promise<void> {
  const cfg = loadCfg();
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) { pushMsg('is-err', '没配 AI：设置里填 Key 再让它挑'); return; }
  const d = await reconDiff();
  if (!d.phone || !d.desk || !d.both.length) return;
  const pm = entryMapOf(d.phone);
  const dm = entryMapOf(d.desk);
  const lines = d.both.slice(0, 12).map((r, i) => {
    const a = pm.get(r.id);
    const b = dm.get(r.id);
    const clip = (t?: string): string => String(t || '').replace(/\s+/g, ' ').slice(0, 120);
    return `${i + 1}. 「${r.name}」\n   手机：${clip(a?.text)}\n   电脑：${clip(b?.text)}`;
  });
  btn.disabled = true;
  btn.textContent = 'AI 正在挑……';
  const prompt = '下面是同一条设定在手机和电脑上的两个版本。挑出每一处**该保留哪个**：'
    + '拿不定的就按"谁的内容更完整/更新"来判。只输出 JSON 数组，不要解释，格式：'
    + '[{"i":1,"pick":"phone"|"desk"}]\n\n' + lines.join('\n');
  try {
    const res = await providerFetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'system', content: '你是合并器，只输出 JSON 数组。' }, { role: 'user', content: prompt }],
        stream: false,
        max_tokens: 400,
      }),
    });
    if (!res.ok) { btn.textContent = 'AI 没回（' + res.status + '）'; btn.disabled = false; return; }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const txt = String(data?.choices?.[0]?.message?.content || '');
    const m = /\[[\s\S]*\]/.exec(txt);
    const picks = m ? (JSON.parse(m[0]) as { i: number; pick: string }[]) : [];
    if (!picks.length) { btn.textContent = 'AI 回的东西看不懂，再试一次'; btn.disabled = false; return; }
    /* 落地：选 phone 的推过去；选 desk 的把电脑那份抄进手机 */
    const toPush: ReconRow[] = [];
    const toPull: ReconRow[] = [];
    for (const p of picks) {
      const row = d.both[Number(p.i) - 1];
      if (!row) continue;
      if (String(p.pick).toLowerCase() === 'desk') toPull.push(row);
      else toPush.push(row);
    }
    if (toPull.length) {
      const st = loadOwnState();
      if (st) {
        for (const row of toPull) {
          const src = dm.get(row.id);
          if (!src) continue;
          const w = st.worlds.find((x) => x.name === src.world);
          if (!w) continue;
          const hit = (w.entries || []).find((e) => entryKey(w.name, e.kind || 'entity', e.name) === row.id);
          if (hit) { hit.name = src.name; hit.text = src.text; hit.type = src.type; hit.timeline = src.timeline; hit.year = src.year; }
        }
        await idb.put(OWN_KEY, st);
        state = st;
      }
    }
    if (toPush.length) {
      const items = toPush.map((row) => {
        const e = pm.get(row.id);
        return { world: e?.world || '', kind: e?.kind || 'entity', name: e?.name || row.name, type: e?.type, timeline: e?.timeline, year: e?.year, doc: e?.text || '' };
      });
      await api('/api/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) });
    }
    btn.textContent = `AI 挑完了：手机 ${toPush.length} 条 / 电脑 ${toPull.length} 条`;
    reconNote = btn.textContent;
    window.setTimeout(() => { void renderRecon(); }, 900);
  } catch (e) {
    btn.textContent = 'AI 挑失败了：' + (e instanceof Error ? e.message : String(e));
    btn.disabled = false;
  }
}

/** 对账的三类差异（面板画一遍、AI 挑一遍，都用它） */
async function reconDiff(): Promise<{
  phone: State | null; base: State | null; desk: State | null;
  pOnly: ReconRow[]; dOnly: ReconRow[]; both: ReconRow[];
}> {
  const phone = loadOwnState();
  const base = loadBaseState();
  let desk: State | null = null;
  try {
    const res = await api('/api/state');
    const d = (res.ok ? await res.json() : null) as State | null;
    desk = d && d.ok ? d : null;
  } catch (e) { desk = null; }
  if (!phone || !base || !desk) return { phone, base, desk, pOnly: [], dOnly: [], both: [] };
  const pm = entryMapOf(phone);
  const dm = entryMapOf(desk);
  const bm = entryMapOf(base);
  const phoneRows = diffPair(bm, pm).concat(diffMarkers(base, phone), diffShapes(base, phone));
  const deskRows = diffPair(bm, dm).concat(diffMarkers(base, desk), diffShapes(base, desk));
  const pIds = new Set(phoneRows.filter((r) => r.tag !== 'del').map((r) => r.id));
  const both = deskRows.filter((r) => pIds.has(r.id));
  const bothIds = new Set(both.map((r) => r.id));
  return {
    phone, base, desk,
    pOnly: phoneRows.filter((r) => !bothIds.has(r.id)),
    dOnly: deskRows.filter((r) => !bothIds.has(r.id)),
    both,
  };
}

/** 把「手机这份改了哪些」推一份给电脑，好让电脑那边也能看对账（第三百六十八轮）。
 *
 *  只推**结论**，不推正文：手机自己已经算好「手机 vs 基线」的变更行，
 *  再把基线导成一个紧凑表（key/名字/种类/正文指纹）—— 电脑拿自己那份跟基线一比，
 *  「只有电脑变 / 两边都变」也能算出来，而不用把整份世界搬过去。
 *  推失败（没连电脑 / 离线）就安静算了，这只是顺带。 */
async function pushReconSnapshot(): Promise<void> {
  const phone = loadOwnState();
  if (!phone) return;
  const base = loadBaseState();
  const rows = base
    ? diffPair(entryMapOf(base), entryMapOf(phone))
      .concat(diffMarkers(base, phone), diffShapes(base, phone))
    : [];
  /* 指纹：正文归一后的 32 位哈希（不传正文，省流量也不用担心隐私） */
  const fp = (t?: string): string => {
    const s = normDoc(String(t || ''));
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + ':' + s.length;
  };
  const pack = (s: State | null): { k: string; n: string; kd: string; fp: string }[] => {
    const out: { k: string; n: string; kd: string; fp: string }[] = [];
    for (const w of s?.worlds || []) {
      for (const e of w.entries || []) {
        out.push({
          k: entryKey(w.name, e.kind || 'entity', e.name),
          n: e.name,
          kd: e.kind || 'entity',
          fp: fp(e.text),
        });
      }
    }
    return out;
  };
  try {
    await api('/api/phone-state', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        at: Date.now(),
        rows: rows.map((r) => ({ id: r.id, name: r.name, tag: r.tag, kind: r.kind || 'entry' })),
        base: pack(base),
      }),
    });
  } catch (e) { /* 没连电脑就下一次再说 */ }
}

async function renderRecon(): Promise<void> {
  const host = document.getElementById('recon');
  if (!host) return;
  /* 手机这份还没有数据（刚装上 / 刚配对）：直接给"拉一份下来"这条路，别只说"不用对账" */
  if (!hasOwnState()) {
    host.innerHTML = `<p class="cfghint" style="margin:0">手机这份还没有数据 —— 点下面把电脑那份拉下来。</p>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="plain cfgmini" id="reconDown">电脑 → 手机（整份）</button>
      </div>
      <p class="cfghint" id="reconMsg" style="margin:6px 0 0"></p>`;
    const d0 = document.getElementById('reconDown') as HTMLButtonElement | null;
    if (d0) {
      let armed0 = false;
      d0.onclick = async () => {
        if (!armed0) { armed0 = true; d0.textContent = '再点一次：手机会变成电脑那份'; return; }
        const say = document.getElementById('reconMsg');
        try {
          const res = await api('/api/state');
          const d = (res.ok ? await res.json() : null) as State | null;
          if (!d || !d.ok) { if (say) say.textContent = '连不上电脑'; armed0 = false; d0.textContent = '电脑 → 手机（整份）'; return; }
          state = d;
          setBaseState(d);
          saveOwnState();
          graphCache = null;
          applyTheme(state.theme);
          renderView();
          void renderRecon();
        } catch (e) {
          if (say) say.textContent = '连不上电脑';
          armed0 = false;
          d0.textContent = '电脑 → 手机（整份）';
        }
      };
    }
    return;
  }
  /* 顺手给电脑推一份（电脑那边「手机对账」面板看的就是它） */
  void pushReconSnapshot();
  const phone = loadOwnState();
  const base = loadBaseState();
  let desk: State | null = null;
  try {
    const res = await api('/api/state');
    const d = (res.ok ? await res.json() : null) as State | null;
    desk = d && d.ok ? d : null;
  } catch (e) { desk = null; }
  if (!host.isConnected) return;
  const phoneChanges = ((): ReconRow[] => {
    if (!base || !phone) return [];
    const rows = diffPair(entryMapOf(base), entryMapOf(phone));
    /* 标记也一起算（第三百二十二轮）：手机上标的点要出现在"手机这边"，推的时候也带上 */
    return rows.filter((r) => r.tag !== 'del').concat(diffMarkers(base, phone), diffShapes(base, phone));
  })();
  const upLabel = phoneChanges.length ? `手机 → 电脑（${phoneChanges.length} 条）` : '手机 → 电脑';
  const btns = `
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      <button class="plain cfgmini" id="reconDown">电脑 → 手机（整份）</button>
      <button class="plain cfgmini" id="reconUp"${phoneChanges.length ? '' : ' disabled'}>${upLabel}</button>
      <button class="plain cfgmini" id="reconAI" disabled title="两边都改过的，让它一条条挑">让 AI 挑</button>
    </div>
    <p class="cfghint" id="reconMsg" style="margin:6px 0 0"></p>`;
  if (!desk) {
    host.innerHTML = `<p class="cfghint" style="margin:0">连不上电脑，现在只能看手机这份。</p>${btns}`;
  } else if (!base) {
    host.innerHTML = `<p class="cfghint" style="margin:0">这份是旧版本留下的，还没有基线 —— 只能整份比。</p>${btns}`;
  } else {
    const pm = entryMapOf(phone);
    const dm = entryMapOf(desk);
    const bm = entryMapOf(base);
    const phoneRows = diffPair(bm, pm).concat(diffMarkers(base, phone), diffShapes(base, phone));
    const deskRows = diffPair(bm, dm).concat(diffMarkers(base, desk), diffShapes(base, desk));
    /* 两边都动过的：id 同时出现在两边的变化里 */
    const pIds = new Set(phoneRows.filter((r) => r.tag !== 'del').map((r) => r.id));
    const both = deskRows.filter((r) => pIds.has(r.id));
    const bothIds = new Set(both.map((r) => r.id));
    const pOnly = phoneRows.filter((r) => !bothIds.has(r.id));
    const dOnly = deskRows.filter((r) => !bothIds.has(r.id));
    host.innerHTML = `
      <p class="cfghint" style="margin:0 0 6px">只有手机变了 ${pOnly.length} 条 · 只有电脑变了 ${dOnly.length} 条 · 两边都变了 ${both.length} 条</p>
      ${pOnly.length ? `<p class="cfghint" style="margin:6px 0 0">手机这边：</p>${reconRowsHtml(pOnly)}` : ''}
      ${dOnly.length ? `<p class="cfghint" style="margin:6px 0 0">电脑那边：</p>${reconRowsHtml(dOnly)}` : ''}
      ${both.length ? `<p class="cfghint" style="margin:6px 0 0">两边都动过（要挑一个）：</p>${reconRowsHtml(both)}` : ''}
      ${!pOnly.length && !dOnly.length && !both.length ? '<p class="cfghint" style="margin:0">两边一样，没什么要对。</p>' : ''}
      ${btns}`;
    /* 按钮文案/可用状态要等 both 算出来才能定 */
    const aiEl = document.getElementById('reconAI') as HTMLButtonElement | null;
    if (aiEl) {
      aiEl.disabled = !both.length;
      aiEl.textContent = both.length ? `让 AI 挑（${both.length} 处冲突）` : '让 AI 挑';
    }
  }
  /** 把手机那份里「电脑没有」的标记/区域并进电脑那份（按 世界+地图名+label/名字 去重）。
   *  返回一句人话（没保住东西就返回空串）。 */
  const mergePhoneMapEdits = (target: State, mine: State | null): string => {
    if (!mine || !mine.worlds) return '';
    let mk = 0;
    let rg = 0;
    for (const mw of mine.worlds) {
      const tw = (target.worlds || []).find((x) => x.name === mw.name);
      if (!tw) continue;
      const tm = (tw.maps || [])[0];
      if (!tm) continue;
      for (const mm of mw.maps || []) {
        if (mm.name !== tm.name) continue;
        const haveM = new Set((tm.markers || []).map((k) => `${k.label}@${Math.round(k.x)},${Math.round(k.y)}`));
        for (const k of mm.markers || []) {
          const key = `${k.label}@${Math.round(k.x)},${Math.round(k.y)}`;
          if (haveM.has(key)) continue;
          tm.markers.push(k);
          haveM.add(key);
          mk += 1;
        }
        const haveR = new Set((tm.regions || []).map((r) => r.name));
        for (const r of mm.regions || []) {
          if (haveR.has(r.name)) continue;
          tm.regions.push(r);
          haveR.add(r.name);
          rg += 1;
        }
      }
    }
    if (!mk && !rg) return '';
    return `拉好了；手机上加的 ${mk} 个标记、${rg} 个区域也留着了`;
  };

  const down = document.getElementById('reconDown') as HTMLButtonElement | null;
  if (down) {
    let armed = false;
    const reset = (): void => { armed = false; down.textContent = '电脑 → 手机（整份）'; };
    down.onclick = async () => {
      if (!armed) { armed = true; down.textContent = '再点一次：手机会变成电脑那份'; return; }
      const say = document.getElementById('reconMsg');
      try {
        const res = await api('/api/state');
        const d = (res.ok ? await res.json() : null) as State | null;
        if (!d || !d.ok) { if (say) say.textContent = '连不上电脑'; reset(); return; }
        /* ⚠️ 整份替换会把"手机上才有的地图标记/区域"冲掉 —— AI 刚标的点、刚画的区全没了。
           （用户 2026-12-10 报「AI 画的点手机上看不到」，其实是又被拉了一次。）
           ⇒ 拉之前先把手机这边的标记/区域按「世界+地图名」并进电脑那份，同名的不重复。 */
        const kept = mergePhoneMapEdits(d, state);
        state = d;
        /* 拉下来的这份就是基线（之后手机改了才算差异），并且**存成手机自己那份** —— 从此不依附电脑 */
        setBaseState(d);
        saveOwnState();
        graphCache = null;
        applyTheme(state.theme);
        renderView();
        if (say && kept) say.textContent = kept;
        const pk = document.getElementById('cfg');
        if (pk) window.setTimeout(() => pk.classList.remove('is-on'), 300);
      } catch (e) {
        if (say) say.textContent = '连不上电脑';
        reset();
      }
    };
  }

  /* 让 AI 挑：把「两边都改过」的那几条丢给它，它回 JSON 说每条用哪边，我们再落地 */
  const aiBtn = document.getElementById('reconAI') as HTMLButtonElement | null;
  if (aiBtn) {
    aiBtn.onclick = () => { void askAIRecon(aiBtn); };
  }

  /* 手机 → 电脑：把手机这边改过的条目推过去（正文 + 名字 + 类型/年份）。
     推完把基线挪到手机现在这份 —— 再对账时这边就算"已经同步过了"。 */
  const up = document.getElementById('reconUp') as HTMLButtonElement | null;
  const msg = document.getElementById('reconMsg');
  if (msg && reconNote) msg.textContent = reconNote;      /* 重画之后把上一条回执补回去 */
  if (up && msg) {
    let armed = false;
    up.onclick = async () => {
      if (!phoneChanges.length) return;
      if (!armed) { armed = true; up.textContent = '再点一次：推到电脑上'; return; }
      const pm = entryMapOf(loadOwnState());
      const items = phoneChanges.filter((r) => !r.kind || r.kind === 'entry').map((r) => {
        const e = pm.get(r.id);
        return {
          world: e?.world || '',
          kind: e?.kind || 'entity',
          name: e?.name || r.name,
          type: e?.type,
          timeline: e?.timeline,
          year: e?.year,
          doc: e?.text || '',
        };
      });
      /* 地图标记也一起推（按 label 在电脑那头去重，重复推不会叠） */
      const maps = (state?.worlds || []).flatMap((w) => (w.maps || []).map((m) => ({
        world: w.name,
        name: m.name,
        markers: (m.markers || []).map((k) => ({ label: k.label, x: k.x, y: k.y })),
        regions: (m.regions || []).map((r) => ({ name: r.name, fill: r.fill, points: r.points || [] })),
        lines: (m.lines || []).map((ln) => ({ kind: ln.kind || 'river', points: ln.points || [] })),
      })));
      up.disabled = true;
      msg.textContent = '正在推……';
      reconNote = msg.textContent;
      try {
        const res = await api('/api/apply', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ items, maps }),
        });
        const data = (await res.json()) as { ok?: boolean; applied?: number; created?: number; updated?: number; mapMarkers?: number; mapShapes?: number; skipped?: string[]; error?: string };
        if (!data.ok) {
          msg.textContent = '没推过去：' + (data.error || '电脑那边拒绝了');
          reconNote = msg.textContent;
          up.disabled = false;
          return;
        }
        const skipped = data.skipped && data.skipped.length ? `；跳过 ${data.skipped.length} 条（${data.skipped.slice(0, 2).join('；')}）` : '';
        msg.textContent = `推过去 ${data.applied || 0} 条（新建 ${data.created || 0} / 更新 ${data.updated || 0}）`
          + (data.mapMarkers ? ` · 地图标记 +${data.mapMarkers}` : '')
          + (data.mapShapes ? ` · 区域/线 +${data.mapShapes}` : '') + skipped;
        reconNote = msg.textContent;
        /* 基线 = 手机这份 ∪ 电脑独有的条目。
           ⚠️ 不能直接拿刚拉的 /api/state 当基线：派生索引要等 vault 落盘才刷新，
           刚推过去的那条可能还不在里面 ⇒ 下次对账会把它算成"两边都改过"。
           手机这份是刚推出去的内容，以它为准，再补上电脑那边有、手机没有的。 */
        try {
          const fresh = await api('/api/state');
          const d2 = (fresh.ok ? await fresh.json() : null) as State | null;
          const own = loadOwnState();
          if (own) {
            const merged = JSON.parse(JSON.stringify(own)) as State;
            if (d2 && d2.ok) {
              const have = new Set<string>();
              for (const w of merged.worlds) for (const e of w.entries) have.add(entryKey(w.name, e.kind || 'entity', e.name));
              for (const w of d2.worlds) {
                let tw = merged.worlds.find((x) => x.name === w.name);
                if (!tw) { tw = { name: w.name, entries: [] }; merged.worlds.push(tw); }
                for (const e of w.entries) {
                  if (!have.has(entryKey(w.name, e.kind || 'entity', e.name))) tw.entries.push({ ...e });
                }
              }
            }
            setBaseState(merged);
          }
        } catch (e) { /* 拉不到就算了，下次对账会重新算 */ }
        window.setTimeout(() => { void renderRecon(); }, 900);
      } catch (e) {
        msg.textContent = '没推过去：' + (e instanceof Error ? e.message : String(e));
        reconNote = msg.textContent;
        up.disabled = false;
      }
    };
  }
}

/* ── 手机会话（第二百零一轮）──
   手机有一份**自己的**会话列表和历史，存在本机，跟电脑那套完全分开。
   电脑的会话只在这台手机能连上电脑时才列出来，并且带「电脑」标注 —— 那是别人的东西，别混。
   发给电脑跑的时候，把手机这份最近几轮拼进正文（`【之前聊过】`），
   这样电脑那边不用维护一份"手机的历史"，也不会把两边串起来。 */
interface MsSession { id: string; name: string; count: number }
const MS_KEY = 'lk-m-sessions';
const MS_HIST = 'lk-m-hist';
/** 自动压缩（第三百二十四轮；第三百二十五轮改成按上下文比例留）。
 *  用户：「有点少了吧，要不留多一点，比如 25% 最长上下文」。
 *  所以不再按条数留，而是**按字数预算**留最近 25% 上下文的原话，更早的压进摘要。
 *  ⚠️ 没有 tokenizer，按"1 token ≈ 1.5 个汉字"粗算（中文多；纯英文会偏保守，宁可多留）。 */
const MS_KEEP_RATIO = 0.25;
const MS_CHARS_PER_TOKEN = 1.5;
const MS_SUM = 'lk-m-sum';          /* { [sid]: 摘要正文 } */

/** 这个模型的上下文窗口（token）。常见的几个写死，认不出就给 64k。 */
function modelCtxTokens(model: string): number {
  const m = String(model || '').toLowerCase();
  if (m.includes('deepseek')) return 128000;      /* deepseek-chat v3.2 起 128k */
  if (m.includes('qwen3') || m.includes('qwen-max') || m.includes('qwen-plus')) return 128000;
  if (m.includes('gpt-4.1') || m.includes('gpt-5')) return 1000000;
  if (m.includes('gemini')) return 1000000;
  if (m.includes('claude')) return 200000;
  if (m.includes('gpt-4o') || m.includes('gpt-4-turbo')) return 128000;
  return 64000;
}

/** 原话最多占多少字：`上下文 × 25%`，但**封顶 16000 字**（约 10k token）。
 *  为什么封顶：长上下文模型按比例留会变成几十万字（1M 上下文的 25% = 37 万字），
 *  钱和延迟都按那个走，而模型对中间那截本来就容易忘 —— 见 ARCHITECTURE 第三百二十六轮。 */
const MS_BUDGET_MAX = 16000;

function keepBudgetChars(): number {
  const cfg = loadCfg();
  const byRatio = Math.round(modelCtxTokens(cfg.model) * MS_KEEP_RATIO * MS_CHARS_PER_TOKEN);
  return Math.min(byRatio, MS_BUDGET_MAX);
}

/** 从后往前累加，返回"够预算"的那几条的起始下标 */
function keepFromIndex(list: { content?: string }[], budget: number): number {
  let sum = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    sum += String(list[i].content || '').length;
    if (sum > budget) return i + 1;
  }
  return 0;
}

function msList(): MsSession[] {
  try {
    const a = JSON.parse(localStorage.getItem(MS_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}
function msSaveList(list: MsSession[]): void {
  try { localStorage.setItem(MS_KEY, JSON.stringify(list)); } catch (e) { /* 无痕 */ }
}
/* ──────────────────────────────────────────────────────────────
   消息树 v3（第三百六十轮）：**显式 path**

   为什么是树（第三百四十七轮）：「重新生成」和「修改我的消息」本质是同一个
   操作 —— 在某个父节点下再挂一个孩子，然后把指针挪过去。
   扁平数组做不到，因为它没有「哪条接在哪条后面」的信息。

   为什么要有 path（第三百六十轮）：v2 只记 `leafId`（停在哪个叶子），
   「该显示什么」靠**从叶子往上回溯 parent 链**推断。一旦树有分叉就推不出来，
   只好一层层补：`tail` / `deepestLeaf` / `unlinkToolNodes` / 锚点还原 ——
   每一条都在补一个推不出来的场景（见 HANDOFF-2026-12-09-b.md §二）。

   现在 `path` 是**唯一真相**，渲染直接遍历它，不再回溯：
     · 发消息    → 新节点 parent = path 末，path.push
     · 重新生成  → path 截到旧回答那一格之前，再 push 新回答（旧回答留在 nodes 里成兄弟）
     · 切分支    → path 截到目标之前，接上目标 + 它记着的「首选孩子链」
     · 删一轮    → path 截到那一轮之前（nodes 里整棵子树删掉）
     · 压缩      → path = path.slice(n)，顺手剪掉已经走不到的祖先

   老数据不迁移：v !== 3 一律当空会话（用户 2026-12-09：「迁移完我也会把
   当前会话删掉，新开一个防止数据污染」）。
   ────────────────────────────────────────────────────────────── */

/** 一条消息节点（树的一格）。 */
interface MsNode {
  id: string;
  role: string;
  content: string;
  reasoning?: string;
  /** 这一轮调了哪些工具（一行小字）。挂在回答节点上，不单独占一个节点。 */
  tools?: string;
  /** 从这一版往下走时，上次停在哪个孩子（切回来能看到它底下的消息）。
   *  就是 v2 的 `tail`，只是名字对了 —— 它是**存下来的**，不是推断的。 */
  preferred?: string;
  /** 上一条是谁。根消息是 null */
  parent: string | null;
  /** 按时间递增，用来给兄弟排序 */
  at: number;
}

/** 一个会话的历史：一棵树 + 当前要显示的那条时间线。 */
interface MsTree {
  v: 3;
  nodes: Record<string, MsNode>;
  /** ★ 唯一真相：要显示的节点 id，正序。渲染 / 上下文 / 翻页全走它。 */
  path: string[];
}

function newNodeId(): string {
  return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

const EMPTY_TREE = (): MsTree => ({ v: 3, nodes: {}, path: [] });

/** 读某个会话的树（v2 及更早的数据直接丢；坏数据返回空树）。 */
function msTree(sid: string): MsTree {
  try {
    const raw = JSON.parse(localStorage.getItem(MS_HIST) || '{}') as Record<string, MsTree | undefined>;
    const v = raw[sid];
    if (!v || v.v !== 3 || !v.nodes || typeof v.nodes !== 'object' || !Array.isArray(v.path)) {
      return EMPTY_TREE();
    }
    /* 兜一下脏 path：指向已删节点的 id 剔掉（不做这只是防御，正常不会出现） */
    const path = v.path.filter((id) => !!v.nodes[id]);
    const t = path.length === v.path.length ? v : { ...v, path };
    if (msDedupe(t)) {
      raw[sid] = t;
      try { localStorage.setItem(MS_HIST, JSON.stringify(raw)); } catch (e) { /* 满了 */ }
    }
    return t;
  } catch (e) {
    return EMPTY_TREE();
  }
}

/** 一次性清理：把「同一条回答存了两遍」并掉。
 *
 *  第三百六十一轮之前的 bug：`say()` 的 finally 又 push 了一次回答
 *  （`sayDirect` 里已经 push 过），于是每轮结尾都多一条**内容完全一样**的 assistant 节点。
 *  它的后果不是"多一行"那么简单 —— 点最后一条的「重新生成」时，截断只截掉后面那条，
 *  被截掉后重复的那条就露出来了，看着像「老的一条还在、新回答冒到它下面」。
 *
 *  合并方式：后一条的孩子挂到前一条，`path` 里的 id 换成前一条，前一条继承 `preferred`。
 */
function msDedupe(t: MsTree): boolean {
  let dirty = false;
  const keepBy = new Map<string, MsNode>();
  /* 按时间从早到晚走：先遇到的那条当保留者，后来的并进去。
     ⚠️ 只并「同一瞬间连着存两次」的（<2 秒）。用户手动重新生成出来的两版之间
     至少隔着等回答那几秒，不能当成重复并掉 —— 那样会白丢一个版本。 */
  for (const n of Object.values(t.nodes).sort((a, b) => a.at - b.at)) {
    if (n.role !== 'assistant' || !t.nodes[n.id]) continue;
    const key = String(n.parent) + '\u0000' + n.content;
    const keep = keepBy.get(key);
    if (!keep) { keepBy.set(key, n); continue; }
    if (n.at - keep.at > 2000) continue;
    for (const c of Object.values(t.nodes)) if (c.parent === n.id) c.parent = keep.id;
    if (keep.preferred === n.id) keep.preferred = n.preferred;
    t.path = t.path.map((id) => (id === n.id ? keep.id : id));
    delete t.nodes[n.id];
    dirty = true;
  }
  if (!dirty) return false;
  /* path 里可能连出同一个 id 两次（被留下的那条本来就在 path 上） */
  t.path = t.path.filter((id, i) => id !== t.path[i - 1]);
  return true;
}

/** 当前要显示的那条时间线（正序节点）。**渲染和上下文都走它**，不再从叶子回溯。 */
function msPath(t: MsTree): MsNode[] {
  return t.path.map((id) => t.nodes[id]).filter((n): n is MsNode => !!n);
}

/** 写回某个会话的树。 */
function msTreeSave(sid: string, t: MsTree): void {
  try {
    const raw = JSON.parse(localStorage.getItem(MS_HIST) || '{}') as Record<string, unknown>;
    raw[sid] = t;
    localStorage.setItem(MS_HIST, JSON.stringify(raw));
  } catch (e) { /* 失败不影响当前会话 */ }
}

/** 同一个父节点下的所有孩子，按时间排序（翻页器 / 切分支用）。 */
function siblingsOf(t: MsTree, parent: string | null): MsNode[] {
  return Object.values(t.nodes).filter((n) => n.parent === parent).sort((a, b) => a.at - b.at);
}

/** **兼容层**：仍然返回「当前路径」的扁平数组。上层几十处调用都靠这个形状。 */
function msHist(): Record<string, { role: string; content: string; reasoning?: string }[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(MS_HIST) || '{}') as Record<string, unknown>;
    const out: Record<string, { role: string; content: string; reasoning?: string }[]> = {};
    for (const sid of Object.keys(raw)) {
      const t = msTree(sid);
      out[sid] = msPath(t).map((n) => ({
        role: n.role, content: n.content,
        ...(n.reasoning ? { reasoning: n.reasoning } : {}),
        ...(n.tools ? { tools: n.tools } : {}),
      }));
    }
    return out;
  } catch (e) { return {}; }
}

/** 记一条消息，返回新节点 id（空则是没存成）。要给它单独播进场动画时用得上。 */
function msHistPush(
  id: string,
  role: 'user' | 'assistant',
  content: string,
  reasoning?: string,
  tools?: string,
): string {
  if (!id) return '';
  const t = msTree(id);
  const node: MsNode = {
    id: newNodeId(),
    role: String(role),
    /* 思考内容也要存 —— 不存的话切屏重画只剩正文 */
    content: content.slice(0, 4000),
    ...(reasoning ? { reasoning: reasoning.slice(0, 4000) } : {}),
    ...(tools ? { tools: String(tools).slice(0, 200) } : {}),
    parent: t.path.length ? t.path[t.path.length - 1] : null,
    at: Date.now(),
  };
  t.nodes[node.id] = node;
  t.path.push(node.id);
  /* 记下「我现在看到哪儿」：切走再回来，才知道该接着显示到哪儿 */
  msRemember(t);
  msTreeSave(id, t);

  const list = msList();
  const hit = list.find((x) => x.id === id);
  if (hit) { hit.count = t.path.length; msSaveList(list); }
  return node.id;
}

/* ── 树形操作 ── */



/** 把回答写进指定节点。 */
function msSetNodeContent(
  sid: string, nodeId: string, content: string, reasoning?: string, tools?: string,
): void {
  const t = msTree(sid);
  const n = t.nodes[nodeId];
  if (!n) return;
  n.content = content.slice(0, 4000);
  if (reasoning) n.reasoning = reasoning.slice(0, 4000);
  else delete n.reasoning;
  if (tools) n.tools = String(tools).slice(0, 200);
  msTreeSave(sid, t);
}


/** 从 id 开始，沿 `preferred` 一路往下，得到「这条分支上次看到哪儿」。
 *  切分支时用它接上后续消息 —— 记着的就接上，没记过的就停在目标本身。 */
function preferredChain(t: MsTree, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = id;
  while (cur && t.nodes[cur] && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = t.nodes[cur].preferred ?? null;
  }
  return out;
}

/** 把「我现在看到的这条时间线」记进各节点的 `preferred`。
 *
 *  为什么必须记：`preferred` 单独一个字段记不住「我停在答二，然后接着问了问三」——
 *  重新生成时会把 问二.preferred 改成新回答，之后切回答二再往下聊，
 *  再从别处切回来就只走到那个新回答，底下的问三/答三看着像丢了。
 *  每次 path 变了都写一遍，切回去才是**原样**恢复。 */
function msRemember(t: MsTree): void {
  for (let i = 0; i < t.path.length - 1; i++) {
    const n = t.nodes[t.path[i]];
    const nx = t.path[i + 1];
    if (n && t.nodes[nx]) n.preferred = nx;
  }
}

/** 切到同一父节点下的另一个兄弟。
 *
 *  「走到最深」和「只停在这条」各有毛病：
 *    · 走最深 ⇒ 如果这一版后面还有后续对话，翻页器会跑到中间，看着像"没了"
 *    · 只停这条 ⇒ 那一版下面后来发的消息被藏起来，看着像"丢了"
 *  现在两边都不靠推断：path 截到这一格之前，然后接上目标 + 它记着的
 *  `preferred` 链。记过就接到底，没记过就停在它本身，两种都不会错。 */
function msSwitchSibling(sid: string, nodeId: string, delta: number): string | null {
  const t = msTree(sid);
  const n = t.nodes[nodeId];
  if (!n) return null;
  const idx = t.path.indexOf(nodeId);
  if (idx < 0) return null;
  const list = siblingsOf(t, n.parent);
  if (list.length < 2) return null;
  let i = list.findIndex((x) => x.id === nodeId);
  if (i < 0) return null;

  i = (i + delta + list.length) % list.length;
  const target = list[i];
  t.path = t.path.slice(0, idx).concat(preferredChain(t, target.id));
  msRemember(t);
  msTreeSave(sid, t);
  /* 返回切到的那一格：重画时要把它的图标行钉在视口里（见 renderMsgs 的 pin） */
  return target.id;
}

/** 删掉某一轮（whole = 删 assistant 时连它的 user 一起删），连同整条后代枝。
 *  返回删完之后 path 的最后一格（调用方拿它钉住视角：删完停在剩下那段上）。 */
function msDeleteTurn(sid: string, nodeId: string, whole: boolean): string | null {
  const t = msTree(sid);
  const n = t.nodes[nodeId];
  if (!n) return null;
  let top = n;
  if (whole && n.role === 'assistant' && n.parent && t.nodes[n.parent]) top = t.nodes[n.parent];

  /* ① path 截到这一轮之前：这一轮和它后面的一起离开时间线 */
  const idx = t.path.indexOf(top.id);
  if (idx < 0) return null;
  t.path = t.path.slice(0, idx);

  /* ② nodes 里把这棵子树删掉（留着它们的父指着被删的节点，就是脏数据） */
  const kill = new Set<string>();
  const walk = (id: string): void => {
    if (kill.has(id)) return;
    kill.add(id);
    for (const c of Object.values(t.nodes)) if (c.parent === id) walk(c.id);
  };
  walk(top.id);
  for (const id of kill) delete t.nodes[id];
  /* ③ 谁还记着这个孩子，就忘了它 */
  for (const m of Object.values(t.nodes)) if (m.preferred && kill.has(m.preferred)) delete m.preferred;

  msTreeSave(sid, t);

  const list = msList();
  const hit = list.find((x) => x.id === sid);
  if (hit) { hit.count = t.path.length; msSaveList(list); }
  return t.path.length ? t.path[t.path.length - 1] : null;
}

/** 剪掉从 path 走不到的节点（压缩后用：老的开头已经不在时间线上）。
 *  剪完 `path[0]` 就是新的根 —— 于是「历史从头开始」这件事不用额外字段表示。 */
function msPrune(t: MsTree): void {
  const keep = new Set<string>();
  const walk = (id: string): void => {
    if (keep.has(id) || !t.nodes[id]) return;
    keep.add(id);
    for (const c of Object.values(t.nodes)) if (c.parent === id) walk(c.id);
  };
  for (const id of t.path) walk(id);
  for (const id of Object.keys(t.nodes)) if (!keep.has(id)) delete t.nodes[id];
  for (const m of Object.values(t.nodes)) {
    if (m.preferred && !t.nodes[m.preferred]) delete m.preferred;
  }
  const first = t.path.length ? t.nodes[t.path[0]] : null;
  if (first) first.parent = null;
}

/** 压缩用：丢掉当前路径最前面 n 条（树的分支照旧留着，不像以前那样压成单链）。 */
function msDropPathHead(sid: string, n: number): void {
  const t = msTree(sid);
  t.path = t.path.slice(Math.max(0, n));
  msPrune(t);
  msTreeSave(sid, t);
}

function msSums(): Record<string, string> {
  try {
    const o = JSON.parse(localStorage.getItem(MS_SUM) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
}

function msSumOf(id: string): string {
  return String(msSums()[id] || '');
}

function msSetSum(id: string, text: string): void {
  const all = msSums();
  if (text) all[id] = text; else delete all[id];
  try { localStorage.setItem(MS_SUM, JSON.stringify(all)); } catch (e) { /* 算了 */ }
}

/**
 * 一轮结束后调用（不阻塞回复）：历史超过 MS_COMPACT_AT 就把前面那段压进摘要。
 * 摘要 + 最近 MS_KEEP_RECENT 条原话一起喂给模型 —— 比"硬砍到 16 条"记得住得多。
 */
async function compactSession(sid: string): Promise<void> {
  const hist = (msHist()[sid] || []);
  const cut = keepFromIndex(hist, keepBudgetChars());
  if (cut <= 0) return;                       /* 全在预算内：不用压 */
  const dropped = hist.slice(0, cut);
  const droppedChars = dropped.reduce((n, m) => n + String(m.content || '').length, 0);
  if (droppedChars < 800) return;             /* 太少的别压，省一次调用 */
  const cfg = loadCfg();
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) return;
  const prev = msSumOf(sid);
  const convo = dropped
    .map((m) => `${m.role === 'user' ? '我' : '你'}：${String(m.content || '').replace(/\s+/g, ' ').slice(0, 400)}`)
    .join('\n');
  /* 结构化摘要：比"泛泛的梗概"有用 —— 模型拿它来接话，一眼能看出"定了什么、还差什么" */
  const prompt = '把下面的对话压成不超过 400 字的摘要，**按这四段写**，没有的就写「（无）」：\n'
    + '【已定的设定】…\n【人物关系】…\n【未决问题】…\n【当前场景】…\n'
    + '只输出这四段，不要评论、不要客套、不要「好的」。\n\n'
    + (prev ? `【已有摘要】\n${prev}\n\n` : '')
    + `【要并进去的】\n${convo}`;
  try {
    const res = await providerFetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: '你是摘要器，只输出摘要正文。' },
          { role: 'user', content: prompt },
        ],
        stream: false,
        max_tokens: 900,
      }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!text) return;
    /* 期间可能又来了新消息：按"前面这几条"切掉，不按长度重算 */
    msDropPathHead(sid, Math.min(dropped.length, (msHist()[sid] || []).length));
    msSetSum(sid, text.slice(0, 2400));
    const list = msList();
    const hit = list.find((x) => x.id === sid);
    if (hit) { hit.count = (msHist()[sid] || []).length; msSaveList(list); }
    void tidyMemo(cfg);      /* 顺手把记忆/待讨论理一理（第三百八十五轮） */
  } catch (e) { /* 压不动就算了，下一轮再试；绝不能因为摘要失败影响聊天 */ }
}

/** 压缩的时候顺手整理记忆与待讨论：去重、合并同类、删掉过时的。
 *  条目少（<6）不跑，省一次请求；整理失败就保持原样。 */
async function tidyMemo(cfg: AiCfg): Promise<void> {
  const m = loadMemo();
  const open = m.todo.filter((t) => !t.done);
  if (m.memory.length + open.length < 6) return;
  const prompt = '下面是我的「记忆」和「待讨论」。请去重、合并同类、把明显过时的删掉。'
    + '只输出 JSON，不要解释：{"memory":["…"],"todo":["…"]}'
    + '（保持精炼，但别丢重要信息；原文能合并的就合并成一条）\n\n'
    + '记忆：\n' + m.memory.map((x) => '- ' + x).join('\n')
    + '\n\n待讨论：\n' + open.map((x) => '- ' + x.text).join('\n');
  try {
    const res = await providerFetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'system', content: '你是整理器，只输出 JSON。' }, { role: 'user', content: prompt }],
        stream: false,
        max_tokens: 800,
      }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const txt = String(data?.choices?.[0]?.message?.content || '');
    const hit = /\{[\s\S]*\}/.exec(txt);
    if (!hit) return;
    const j = JSON.parse(hit[0]) as { memory?: unknown[]; todo?: unknown[] };
    const next = loadMemo();
    if (Array.isArray(j.memory)) {
      next.memory = j.memory.map((x) => String(x)).filter(Boolean);
    }
    if (Array.isArray(j.todo)) {
      const done = next.todo.filter((t) => t.done);
      const fresh = j.todo.map((x, i) => ({
        id: 'td' + Date.now().toString(36) + i,
        text: String(x),
        done: false,
      })).filter((t) => t.text);
      next.todo = done.concat(fresh);
    }
    saveMemo(next);
  } catch (e) { /* 整理不动就算了，别影响聊天 */ }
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
/** 同上，给「AI 工具」的守卫用：不经过模型，直接跑一次工具看数据有没有变 */
(window as unknown as { __lkRunTool?: (n: string, a: Record<string, unknown>) => string | Promise<string> }).__lkRunTool =
  (n: string, a: Record<string, unknown>) => runTool(n, a);
/** 同上，给「会话自动压缩」的守卫用 */
(window as unknown as {
  __lkCompact?: (sid: string) => Promise<void>;
  __lkHist?: () => Record<string, { role: string; content: string }[]>;
  __lkSum?: (sid: string) => string;
}).__lkCompact = (sid: string) => compactSession(sid);
(window as unknown as { __lkHist?: () => Record<string, { role: string; content: string }[]> }).__lkHist = () => msHist();
(window as unknown as { __lkSum?: (sid: string) => string }).__lkSum = (sid: string) => msSumOf(sid);
/** 同上，给「安卓返回键」的守卫用（原生事件在浏览器里触发不了） */
(window as unknown as { __lkBack?: () => boolean }).__lkBack = () => handleBack();
/** 同上，给「发消息带的位置」的守卫用 */
(window as unknown as { __lkCtx?: () => string }).__lkCtx = () => contextLine();
/** 同上，给「本轮撤销」的守卫用：begin → run… → end，跟真实一轮一样 */
(window as unknown as {
  __lkTurn?: { begin: () => void; end: () => void; run: (n: string, a: Record<string, unknown>) => string; undo: () => void };
}).__lkTurn = {
  begin: beginTurn,
  end: endTurn,
  run: (n, a) => { const r = runTool(n, a); return typeof r === 'string' ? r : '（这个工具是异步的，钩子里只能同步调）'; },
  undo: undoThisTurn,
};

/** 同上，给「工具调用解析」的守卫用：喂一段文本，看能不能抠出调用 */
(window as unknown as { __lkParseCalls?: (t: string) => { name: string; args: Record<string, unknown> }[] }).__lkParseCalls =
  (t: string) => parseDsml(t);/** 同上，给「会话树」的守卫用：不经过模型，直接推/切/删/压，看 path 对不对。
 *  （`tools/e2e/ms-tree.py` 用它在真浏览器里跑一遍树的所有操作） */
(window as unknown as {
  __lkMs?: {
    tree: () => { v: number; path: string[]; nodes: Record<string, MsNode> };
    push: (role: 'user' | 'assistant', text: string) => void;
    switchTo: (nid: string, delta: number) => string | null;
    del: (nid: string, whole: boolean) => string | null;
    dropHead: (n: number) => void;
    paint: (keep?: boolean) => void;
    clear: () => void;
  };
}).__lkMs = {
  tree: () => {
    const t = msTree(ensureMsSession());
    return { v: t.v, path: t.path.slice(), nodes: t.nodes };
  },
  push: (role, text) => { msHistPush(ensureMsSession(), role, text); },
  switchTo: (nid, delta) => msSwitchSibling(ensureMsSession(), nid, delta),
  del: (nid, whole) => msDeleteTurn(ensureMsSession(), nid, whole),
  dropHead: (n) => { msDropPathHead(ensureMsSession(), n); },
  paint: (keep) => { renderMsgs(!!keep); },
  clear: () => {
    try { localStorage.removeItem(MS_HIST); } catch (e) { /* 算了 */ }
  },
};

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
      await saveVaultSnapshot(files);            /* 存起来，下次冷启动不用再选 */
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
      <span class="searchwrap codex-only">
        <input id="q" class="searchbox" placeholder="搜名字或正文" autocomplete="off" value="${escapeHtml(query)}" />
        <button class="searchclear" id="qclear" aria-label="清空搜索" tabindex="-1">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18"/></svg>
        </button>
      </span>
      <button class="plain codex-only" id="vw">${codexView === 'list' ? '图' : '列表'}</button>
      <div class="bar-picker other-only" id="w"></div>
      <div class="bar-picker map-only" id="lw"></div>
      <button class="plain map-only" id="vec" aria-label="矢量层">矢量</button>
      <button class="plain" id="gear" aria-label="设置" style="display:none">
        <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v0a1.7 1.7 0 0 0 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z"/></svg>
      </button>
    </div>
    <div class="qhist" id="qhist"></div>
    <div id="view" class="view"></div>
    <nav class="tabs" id="tabs">
      <span class="tabs__ink" id="tabsInk" aria-hidden="true"></span>
      <button data-tab="codex">设定库</button>
      <button data-tab="timeline">时间线</button>
      <button data-tab="map">地图</button>
      <button data-tab="lab">实验室</button>
    </nav>
    <button class="ball" id="ball">AI</button>
    <div class="cmask" id="cmask"></div>
    <div class="chat" id="chat">
      <div class="chat__grip" id="grip"></div>
      <div class="chat__head"><strong id="sname" class="sname">跟灵框说</strong><button class="plain" id="memo">记忆</button><button class="plain" id="cx">收起</button></div>
      <div class="msgs" id="msgs"></div>
      <div class="atts" id="atts"></div>
      <div class="say">
        <button id="attach" class="say__att" aria-label="加文件"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg></button>
        <textarea id="say" rows="1" autocomplete="off" spellcheck="false"></textarea>
        <button id="send" aria-label="发送"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13"/><path d="M22 2 15 22 11 13 2 9 22 2Z"/></svg></button>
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
      <div class="sheet__head"><h2 id="dt"></h2><button class="plain" id="dfav" aria-label="收藏">☆</button><button class="plain" id="dsave" aria-label="导出这一条"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg></button><button class="plain" id="dback">返回</button></div>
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
  (document.getElementById('dfav') as HTMLElement).addEventListener('click', () => { toggleFav(curDoc as Entry | null); });
  (document.getElementById('dsave') as HTMLElement).addEventListener('click', () => { exportDoc(curDoc as Entry | null); });
  (document.getElementById('gear') as HTMLElement).addEventListener('click', () => { openCfg(); });
  (document.getElementById('ball') as HTMLElement).addEventListener('click', () => { openChat(); });
  (document.getElementById('cx') as HTMLElement).addEventListener('click', () => { closeChat(); });
  (document.getElementById('memo') as HTMLElement).addEventListener('click', () => { openMemoPanel(); });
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
  document.getElementById('attach')?.addEventListener('click', () => pickAttachments());
  const send = () => { void say(); };
  (document.getElementById('send') as HTMLElement).addEventListener('click', send);
  /* 输入框是多行的（第三百八十一轮）：回车换行、发送走右边那颗键。
     跟着内容长高，超过 132px 自己滚。 */
  const sayEl = document.getElementById('say') as HTMLTextAreaElement | null;
  const growSay = (): void => {
    if (!sayEl) return;
    sayEl.style.height = 'auto';
    const full = sayEl.scrollHeight;
    sayEl.style.height = Math.min(full, 132) + 'px';
    sayEl.classList.toggle('is-multi', full > 46);
  };
  sayEl?.addEventListener('input', growSay);
  /* 搜索框里的清空按钮（第三百零五轮）：有字才露出来 */
  const qIn = document.getElementById('q') as HTMLInputElement | null;
  /* 搜索历史（第三百三十四轮）：停手 900ms 或回车才算"真搜了" */
  let qTimer = 0;
  const noteQuery = (): void => {
    if (!qIn) return;
    const v = qIn.value.trim();
    if (v.length < 2) return;
    pushQHist(v);
    renderQHist();
  };
  if (qIn) {
    qIn.addEventListener('input', () => {
      window.clearTimeout(qTimer);
      qTimer = window.setTimeout(noteQuery, 900);
      renderQHist();
    });
    qIn.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') noteQuery();
    });
    qIn.addEventListener('focus', () => renderQHist(true));
    qIn.addEventListener('blur', () => window.setTimeout(() => renderQHist(), 180));
  }
  const qClr = document.getElementById('qclear') as HTMLElement | null;
  if (qIn && qClr) {
    qIn.addEventListener('input', syncSearchClear);
    /* 按住按钮时别让输入框失焦 —— 否则键盘先收起来再弹出，会闪一下 */
    qClr.addEventListener('pointerdown', (e) => e.preventDefault());
    qClr.addEventListener('click', () => {
      qIn.value = '';
      query = '';
      renderView();            /* 从「搜索」回到「浏览」，走那 140ms 淡入 */
      syncSearchClear();
      qIn.focus();             /* 键盘不收，方便接着打 */
    });
  }
  syncSearchClear();
  syncTabs();
  /* 首屏把指示块直接摆到位（不要动画）；转屏 / 改窗口宽之后重摆一次 */
  updateTabInk(true);
  window.addEventListener('resize', () => updateTabInk(true));
}

/** 搜索框里有字 ⇒ 露出清空按钮（只切 class，进出场的动画交给 CSS） */
function syncSearchClear(): void {
  const q = document.getElementById('q') as HTMLInputElement | null;
  const c = document.getElementById('qclear');
  if (!q || !c) return;
  c.classList.toggle('is-on', !!q.value.trim());
}

function syncTabs(): void {
  document.querySelectorAll<HTMLElement>('.tabs button').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.tab === tab);
  });
  updateTabInk();          /* 胶囊里那块绿滑到当前 tab（横移 + 变宽） */
  /* 顶栏两套控件按语义切换：设定库要搜索框，其余三格要世界下拉 */
  const isCodex = tab === 'codex';
  document.querySelectorAll<HTMLElement>('.codex-only').forEach((el) => { el.style.display = isCodex ? '' : 'none'; });
  document.querySelectorAll<HTMLElement>('.other-only').forEach((el) => { el.style.display = isCodex ? 'none' : ''; });
  const vw = document.getElementById('vw');
  if (vw) vw.textContent = codexView === 'list' ? '图' : '列表';
  /* 顶栏下拉：设定库/地图/实验室 = 选**世界**；时间线页 = 选**时间线**（一条轴一个世界）
     （第二百二十五／二十七轮） */
  const sel = document.getElementById('w') as HTMLElement | null;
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

/* 世界下拉改成自绘浮层后（第二百六十三轮），这里不再往 div 里写 <option> ——
   选项由 syncTabs() 里的 mountPicker 负责。留着这个空调用点只为标记位置。 */
let lastSearchMode = false;

/* 底栏胶囊里那块"滑动的绿"（第三百零六轮）。
   tab 按钮自己不再带背景，改成一颗绝对定位的 .tabs__ink 在按钮之间平移 + 变宽，
   所以切工具时是**胶囊里的指示块滑过去**，内容区还是原来那 140ms 淡入。 */
let inkReady = false;

function updateTabInk(instant = false): void {
  const nav = document.getElementById('tabs') as HTMLElement | null;
  const ink = document.getElementById('tabsInk') as HTMLElement | null;
  const btn = nav?.querySelector<HTMLElement>(`button[data-tab="${tab}"]`);
  if (!nav || !ink || !btn) return;
  if (instant || !inkReady) {
    ink.style.transition = 'none';
    ink.style.transform = `translateX(${btn.offsetLeft}px)`;
    ink.style.width = `${btn.offsetWidth}px`;
    void ink.offsetWidth;                 /* 先认下这个位置，下一次才算过渡 */
    ink.style.transition = '';            /* 交回 CSS 里的那套曲线 / 时长 */
    inkReady = true;
    return;
  }
  ink.style.transform = `translateX(${btn.offsetLeft}px)`;
  ink.style.width = `${btn.offsetWidth}px`;
}

function renderView(fade = true): void {
  const box = document.getElementById('view');
  if (!box) return;
  /* 「在搜索」↔「在浏览」是一次界面切换，必须过渡；但同一次搜索里每敲一个字的重画不能淡入
     （否则一直在闪）—— 所以打字那条路传 fade=false，这里只在模式变了时强行补一次。 */
  const searching = tab === 'codex' && !!query.trim();
  const modeChanged = searching !== lastSearchMode;
  lastSearchMode = searching;
  if (tab !== 'codex' || !searching) lastHitIds = '';   /* 离开搜索就忘掉上一批命中 */
  if (tab === 'timeline') renderTimeline(box);
  else if (tab === 'map') void renderMap(box);
  else if (tab === 'lab') renderLab(box);
  else renderCodex(box);
  if (!fade && !modeChanged) return;
  box.classList.remove('is-fade');
  void box.offsetWidth;
  box.classList.add('is-fade');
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

/** 地图上点中的位置（归一化 0~1）。发消息时会自动带上，AI 就不用瞎猜坐标。 */
let mapPin: { x: number; y: number } | null = null;

/** 当前世界的那张地图（手机只认第一张） */
function curMap(): { w: number; h: number; markers: { label: string; x: number; y: number }[] } | null {
  const w = (state?.worlds || []).find((x) => x.name === curWorldName()) || (state?.worlds || [])[0];
  const m = (w?.maps || [])[0];
  if (!m) return null;
  return { w: m.width || 900, h: m.height || 500, markers: m.markers || [] };
}

/** 区域（文化分区）和开放线：手机上第一次画出来（第三百二十轮）。
    坐标已经是归一化 0~1，viewBox 用 `0 0 1 1` + preserveAspectRatio="none" 直接贴上去。 */
function paintMapShapes(): void {
  const svg = document.getElementById('mapshapes');
  if (!svg) return;
  const w = (state?.worlds || []).find((x) => x.name === curWorldName()) || (state?.worlds || [])[0];
  const m = (w?.maps || [])[0];
  if (!m) { svg.innerHTML = ''; return; }
  const parts: string[] = [];
  for (const r of m.regions || []) {
    const pts = r.points || [];
    if (pts.length < 3) continue;
    const d = 'M' + pts.map((p) => `${p[0].toFixed(4)} ${p[1].toFixed(4)}`).join('L') + 'Z';
    parts.push(`<path d="${d}" fill="${r.fill || 'var(--accent)'}" fill-opacity="0.16" stroke="${r.fill || 'var(--accent)'}" stroke-opacity="0.55" stroke-width="1" vector-effect="non-scaling-stroke" />`);
  }
  for (const ln of m.lines || []) {
    const pts = ln.points || [];
    if (pts.length < 2) continue;
    const d = 'M' + pts.map((p) => `${p[0].toFixed(4)} ${p[1].toFixed(4)}`).join('L');
    parts.push(`<path d="${d}" fill="none" stroke="var(--fg)" stroke-opacity="0.5" stroke-width="1.2" vector-effect="non-scaling-stroke" stroke-linejoin="round" />`);
  }
  svg.innerHTML = parts.join('');
}

/** 把 AI 标的点画在底图上（跟底图同层 ⇒ 缩放/平移跟着走） */
function paintMapMarks(): void {
  const layer = document.getElementById('mapmarks');
  if (!layer) return;
  const m = curMap();
  if (!m) { layer.innerHTML = ''; return; }
  const dots = (m.markers || []).slice(0, 300).map((k) => {
    const x = Math.max(0, Math.min(1, k.x / m.w));
    const y = Math.max(0, Math.min(1, k.y / m.h));
    return `<div class="mapmark" data-label="${escapeHtml(k.label || '')}" style="left:${(x * 100).toFixed(3)}%;top:${(y * 100).toFixed(3)}%"><span></span><b>${escapeHtml(k.label || '')}</b></div>`;
  }).join('');
  const pin = mapPin
    ? `<div class="mappin" style="left:${(mapPin.x * 100).toFixed(3)}%;top:${(mapPin.y * 100).toFixed(3)}%"></div>`
    : '';
  layer.innerHTML = dots + pin;
  /* 点标记：有同名条目就直接打开（没有就只把名字放在提示条上） */
  layer.querySelectorAll<HTMLElement>('.mapmark').forEach((el) => {
    el.style.pointerEvents = 'auto';
    el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const label = el.dataset.label || '';
      const hit = allEntries().find((e) => e.name === label);
      const tip = document.getElementById('maptip');
      if (hit) { openDoc(hit, undefined, el); return; }
      if (tip) {
        tip.style.display = 'block';
        tip.textContent = label ? `${label}（没有同名条目）` : '这个点没名字';
      }
    });
  });
}

/** 点一下地图：记下位置，顶上那行提示出来（发消息时 contextLine 会带上） */
function bindMapTap(wrap: HTMLElement): void {
  let downAt = 0;
  let sx = 0;
  let sy = 0;
  wrap.addEventListener('pointerdown', (ev) => { downAt = Date.now(); sx = ev.clientX; sy = ev.clientY; });
  wrap.addEventListener('pointerup', (ev) => {
    if (Date.now() - downAt > 420) return;                       /* 按住/拖动不算点 */
    if (Math.abs(ev.clientX - sx) > 8 || Math.abs(ev.clientY - sy) > 8) return;
    const plane = document.getElementById('mapplane');
    const tip = document.getElementById('maptip');
    if (!plane) return;
    const r = plane.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    mapPin = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    paintMapMarks();
    if (tip) {
      tip.style.display = 'block';
      tip.textContent = `位置 (${mapPin.x.toFixed(2)}, ${mapPin.y.toFixed(2)}) · 发消息时会带上它`;
    }
  });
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
        <svg class="mapshapes" id="mapshapes" viewBox="0 0 1 1" preserveAspectRatio="none"></svg>
        <div class="mapmarks" id="mapmarks"></div>
      </div>
      <!-- 底图没下来之前先盖住：直接露着黑底很难看（第三百零七轮） -->
      <div class="mapload" id="mapload" role="status">
        <span class="mapload__ring" aria-hidden="true"></span>
        <p id="maploadmsg">正在加载地图…</p>
      </div>
    </div>`;
  const wrap = document.getElementById('mapwrap') as HTMLElement | null;
  const img = document.getElementById('mapimg') as HTMLImageElement | null;
  paintMapShapes();
  paintMapMarks();
  const sel = document.getElementById('lw') as HTMLElement | null;
  const subbar = document.querySelector('.bar') as HTMLElement | null;
  if (!wrap || !img) return;

  bindMapTap(wrap);

  /* 加载遮罩：底图是 4096 的 jpg，经局域网过来要一会儿，这期间别让人对着黑屏。
     · 100ms 内就加载完 ⇒ 连遮罩都不露（避免一闪）
     · 加载完淡出、露出的就是地图（等于一次交叉淡入），然后从 DOM 里摘掉
     · 失败就把文案换成能看懂的一句话，别一直转圈 */
  const loadEl = document.getElementById('mapload');
  const loadMsg = document.getElementById('maploadmsg');
  let loadDone = false;
  const showLoad = window.setTimeout(() => {
    if (!loadDone) loadEl?.classList.add('is-on');
  }, 100);
  const hideLoad = (fail = false): void => {
    if (loadDone) return;
    loadDone = true;
    window.clearTimeout(showLoad);
    if (!loadEl) return;
    if (fail) {
      loadEl.classList.add('is-on', 'is-fail');
      if (loadMsg) loadMsg.textContent = '地图没加载出来 —— 检查网络，或换个图层试试';
      return;
    }
    loadEl.classList.remove('is-on');
    window.setTimeout(() => loadEl.remove(), 260);
  };
  if (img.complete && img.naturalWidth) hideLoad();
  else {
    img.addEventListener('load', () => hideLoad(), { once: true });
    img.addEventListener('error', () => hideLoad(true), { once: true });
  }

  /* 换图层：旧图盖在上面淡出、新图在下面直接换 = 交叉淡入 200ms。
     ⚠️ 只动 opacity —— transform / width 是手势在管的，碰了拖起来会跟手打架。
     换完不重置视野（原来整页重建会把缩放和平移清零，切一下图层又回到原点，很烦）。 */
  const crossfadeLayer = (tag: string): void => {
    const plane = document.getElementById('mapplane');
    if (!plane || !img) return;
    plane.querySelectorAll('.mapimg--fade').forEach((n) => n.remove());   /* 连点两次别叠层 */
    const ghost = document.createElement('img');
    ghost.className = 'mapimg mapimg--fade';
    ghost.src = img.src;
    ghost.alt = '';
    ghost.setAttribute('draggable', 'false');
    plane.insertBefore(ghost, img.nextSibling);          /* 盖在真图上面，轮廓仍在上层 */
    const done = (): void => {
      ghost.style.opacity = '0';
      window.setTimeout(() => ghost.remove(), 240);
    };
    img.src = mapSrc(tag);
    if (img.complete) done();
    else img.addEventListener('load', done, { once: true });
    img.addEventListener('error', () => ghost.remove(), { once: true });
  };

  /* 图层下拉在顶栏（不在页面里），这里负责填选项 */
  if (sel) {
    const onLayer = (v: string): void => {
      try { localStorage.setItem('lk-map-layer', v); } catch (e) { /* 无痕 */ }
      crossfadeLayer(v);
      mountPicker(sel, MAP_LAYERS.map((l) => ({ value: l.tag, label: l.label })), v, onLayer);
    };
    mountPicker(sel, MAP_LAYERS.map((l) => ({ value: l.tag, label: l.label })), cur, onLayer);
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

  /* 图层切换走 mountPicker 的回调（换图层 = 重新 renderMap）。
     原来这里还挂着 `change` 监听读 div.value —— 自绘浮层根本没有这个事件，是旧 select 的残留。 */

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

/** 搜索框下面的"最近搜过"：只有在输入框聚焦、且还没打字时才露出来 */
function renderQHist(force = false): void {
  const box = document.getElementById('qhist');
  const q = document.getElementById('q') as HTMLInputElement | null;
  if (!box || !q) return;
  const list = qHist();
  const focused = document.activeElement === q;
  if (!list.length || (!force && !focused) || (q.value || '').trim()) {
    box.classList.remove('is-on');
    box.innerHTML = '';
    return;
  }
  box.innerHTML = list.slice(0, 8).map((t) => `<button class="qchip" data-q="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')
    + '<button class="qchip qchip--clear" data-clear="1">清空</button>';
  box.classList.add('is-on');
  box.querySelectorAll<HTMLElement>('[data-q]').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.dataset.q || '';
      q.value = v;
      q.dispatchEvent(new Event('input'));
      renderQHist();
    });
  });
  box.querySelector('[data-clear]')?.addEventListener('click', () => {
    try { localStorage.removeItem(QHIST_KEY); } catch (e) { /* 算了 */ }
    renderQHist();
  });
}

/** 收藏面板：点一条就打开它（找不到就提示"这条没了"） */
function openFavs(): void {
  const list = favs();
  /* ⚠️ openPanel() 返回的是 **body**（不是 panel） */
  const body = openPanel('收藏');
  if (!list.length) {
    body.innerHTML = '<div class="empty">还没收藏过。打开一条，右上角点 ☆ 就能收。</div>';
    return;
  }
  body.innerHTML = list.map((f, i) => `<div class="row favrow" data-i="${i}">`
    + `<span class="row__name">${escapeHtml(f.name)}</span>`
    + `<span class="row__meta">${f.path ? '条目' : '按名字'}</span></div>`).join('');
  body.querySelectorAll<HTMLElement>('.favrow').forEach((row) => {
    row.addEventListener('click', () => {
      const f = list[Number(row.dataset.i)];
      const hit = allEntries().find((e) => (f.path && e.path === f.path) || e.name === f.name);
      if (!hit) { pushMsg('is-err', `「${f.name}」已经不在了`); return; }
      const panel = row.closest('.panel') as HTMLElement | null;
      if (panel) {
        panel.classList.add('is-off');
        window.setTimeout(() => panel.remove(), 160);
      }
      window.setTimeout(() => openDoc(hit), 200);
    });
  });
}

/* ── 实验室：灵感 / 结构体 / 回收站 / 备份（全是只读，除了灵感是本地抽卡）── */
function renderLab(box: HTMLElement): void {
  box.innerHTML = `
    <div class="fill">
      <div class="labrow${staggerCls(0)}"${staggerVar(0)} data-lab="inspire"><b>灵感触发器</b><span>抽组合，看看能撞出什么</span></div>
      <div class="labrow${staggerCls(1)}"${staggerVar(1)} data-lab="cfg"><b>设置</b><span>风格 / AI / 连接 / 数据</span></div>
      <div class="labrow${staggerCls(2)}"${staggerVar(2)} data-lab="fav"><b>收藏</b><span>${favs().length ? favs().length + ' 条' : '还没收藏过'}</span></div>
      <div class="labrow${staggerCls(3)}"${staggerVar(3)} data-lab="schema"><b>结构体</b><span>这个世界有哪些类型、各有哪些字段</span></div>
      <div class="labrow${staggerCls(3)}"${staggerVar(3)} data-lab="trash"><b>回收站</b><span>删掉的东西还在这儿（只读）</span></div>
      <div class="labrow${staggerCls(4)}"${staggerVar(4)} data-lab="backups"><b>备份</b><span>数据文件的快照（只读）</span></div>
    </div>`;
  box.querySelectorAll<HTMLElement>('.labrow').forEach((row) => {
    row.addEventListener('click', () => {
      const which = row.dataset.lab;
      if (which === 'inspire') void openInspire();
      if (which === 'fav') openFavs();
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

/** 自绘输入框（替掉 `window.prompt`）：胶囊输入 + 取消/确定，跟全局控件一个形状。
 *  回车=确定，Esc/点空白=取消。 */
function askText(title: string, value: string, onOk: (v: string) => void, placeholder = ''): void {
  const el = document.createElement('div');
  el.className = 'dlg';
  el.innerHTML = `
    <div class="dlg__box">
      <h3 class="dlg__t">${escapeHtml(title)}</h3>
      <input class="cfgin" id="dlgIn" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocapitalize="off" />
      <div class="dlg__row">
        <button class="plain" data-no>取消</button>
        <button class="plain dlg__ok" data-yes>确定</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  const inp = el.querySelector('#dlgIn') as HTMLInputElement;
  const close = (): void => { el.classList.remove('is-on'); window.setTimeout(() => el.remove(), 160); };
  const ok = (): void => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } close(); onOk(v); };
  el.querySelector('[data-yes]')!.addEventListener('click', ok);
  el.querySelector('[data-no]')!.addEventListener('click', close);
  el.addEventListener('click', (ev) => { if (ev.target === el) close(); });
  inp.addEventListener('keydown', (ev) => {
    const k = (ev as KeyboardEvent).key;
    if (k === 'Enter') { ev.preventDefault(); ok(); }
    if (k === 'Escape') close();
  });
  requestAnimationFrame(() => { el.classList.add('is-on'); inp.focus(); inp.select(); });
}

/** 自绘多行编辑框（第三百六十二轮）。
 *  `askText` 是单行胶囊，改一条长消息会挤成一条线，所以这里用圆角矩形 textarea。 */
function askLong(title: string, value: string, onOk: (v: string) => void): void {
  const el = document.createElement('div');
  el.className = 'dlg';
  el.innerHTML = `
    <div class="dlg__box dlg__box--wide">
      <h3 class="dlg__t">${escapeHtml(title)}</h3>
      <textarea class="dlg__ta" id="dlgTa" autocapitalize="off" spellcheck="false">${escapeHtml(value)}</textarea>
      <div class="dlg__row">
        <button class="plain" data-no>取消</button>
        <button class="plain dlg__ok" data-yes>保存</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  const ta = el.querySelector('#dlgTa') as HTMLTextAreaElement;
  const close = (): void => { el.classList.remove('is-on'); window.setTimeout(() => el.remove(), 160); };
  const ok = (): void => { const v = ta.value.trim(); if (!v) { ta.focus(); return; } close(); onOk(v); };
  el.querySelector('[data-yes]')!.addEventListener('click', ok);
  el.querySelector('[data-no]')!.addEventListener('click', close);
  el.addEventListener('click', (ev) => { if (ev.target === el) close(); });
  /* 回车换行、Esc 取消（回车当确定会毁掉多行消息） */
  ta.addEventListener('keydown', (ev) => { if ((ev as KeyboardEvent).key === 'Escape') close(); });
  requestAnimationFrame(() => {
    el.classList.add('is-on');
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  });
}

/** 自绘确认框（替掉 `window.confirm`） */
function askConfirm(text: string, onYes: () => void, yes = '确定'): void {
  const el = document.createElement('div');
  el.className = 'dlg';
  el.innerHTML = `
    <div class="dlg__box">
      <p class="dlg__t">${escapeHtml(text)}</p>
      <div class="dlg__row">
        <button class="plain" data-no>再想想</button>
        <button class="plain dlg__ok" data-yes>${escapeHtml(yes)}</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  const close = (): void => { el.classList.remove('is-on'); window.setTimeout(() => el.remove(), 160); };
  el.querySelector('[data-yes]')!.addEventListener('click', () => { close(); onYes(); });
  el.querySelector('[data-no]')!.addEventListener('click', close);
  el.addEventListener('click', (ev) => { if (ev.target === el) close(); });
  requestAnimationFrame(() => el.classList.add('is-on'));
}

/** 记忆面板（第三百八十五轮）：三块 —— 正在讨论 / 记忆 / 待讨论。
 *  它不在消息历史里，所以压缩碰不到；AI 用 `memo` 工具写，这里可改可删可勾。 */
function openMemoPanel(): void {
  const body = openPanel('记忆');
  const paint = (): void => {
    const m = loadMemo();
    const open = m.todo.filter((t) => !t.done);
    const rowStyle = 'display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid var(--border)';
    const txtStyle = 'flex:1;min-width:0;font-size:13px;line-height:1.5';
    const btnStyle = 'flex:0 0 auto;font-size:12px;padding:4px 12px';
    body.innerHTML = `
      <p class="cfglab">正在讨论</p>
      <div style="${rowStyle}"><span style="${txtStyle}">${m.thread ? escapeHtml(m.thread) : '<span style="opacity:.5">（现在没在讨论什么）</span>'}</span><button class="plain" id="mo-thread" style="${btnStyle}">改</button></div>
      <p class="cfglab">记忆 · ${m.memory.length} 条</p>
      ${m.memory.map((x, i) => `<div style="${rowStyle}"><span style="${txtStyle}">${escapeHtml(x)}</span><button class="plain" data-delmem="${i}" style="${btnStyle}">删</button></div>`).join('') || '<p class="cfghint" style="margin:8px 0">还没有记东西。</p>'}
      <div style="padding:10px 0"><button class="plain" id="mo-addmem" style="${btnStyle}">＋ 记一条</button></div>
      <p class="cfglab">待讨论 · ${open.length} 条</p>
      ${m.todo.map((t, i) => `<div style="${rowStyle}${t.done ? ';opacity:.45' : ''}"><button class="plain" data-donetodo="${i}" style="${btnStyle}">${t.done ? '✓' : '○'}</button><span style="${txtStyle}">${escapeHtml(t.text)}</span><button class="plain" data-deltodo="${i}" style="${btnStyle}">删</button></div>`).join('') || '<p class="cfghint" style="margin:8px 0">没有待讨论的。</p>'}
      <div style="padding:10px 0"><button class="plain" id="mo-addtodo" style="${btnStyle}">＋ 加一条</button></div>`;
    const th = body.querySelector('#mo-thread') as HTMLElement | null;
    if (th) {
      th.onclick = () => {
        askLong('正在讨论什么', loadMemo().thread, (v) => {
          const m2 = loadMemo();
          m2.thread = v.slice(0, 300);
          saveMemo(m2);
          paint();
        });
      };
    }
    body.querySelectorAll<HTMLElement>('[data-delmem]').forEach((b) => {
      b.onclick = () => {
        const m2 = loadMemo();
        m2.memory.splice(Number(b.dataset.delmem), 1);
        saveMemo(m2);
        paint();
      };
    });
    body.querySelectorAll<HTMLElement>('[data-donetodo]').forEach((b) => {
      b.onclick = () => {
        const m2 = loadMemo();
        const t = m2.todo[Number(b.dataset.donetodo)];
        if (!t) return;
        t.done = !t.done;
        saveMemo(m2);
        paint();
      };
    });
    body.querySelectorAll<HTMLElement>('[data-deltodo]').forEach((b) => {
      b.onclick = () => {
        const m2 = loadMemo();
        m2.todo.splice(Number(b.dataset.deltodo), 1);
        saveMemo(m2);
        paint();
      };
    });
    const am = body.querySelector('#mo-addmem') as HTMLElement | null;
    if (am) {
      am.onclick = () => {
        askLong('记一条', '', (v) => {
          const m2 = loadMemo();
          m2.memory.push(v);
          saveMemo(m2);
          paint();
        });
      };
    }
    const at = body.querySelector('#mo-addtodo') as HTMLElement | null;
    if (at) {
      at.onclick = () => {
        askLong('加一条待讨论', '', (v) => {
          const m2 = loadMemo();
          m2.todo.push({ id: 'td' + Date.now().toString(36), text: v, done: false });
          saveMemo(m2);
          paint();
        });
      };
    }
  };
  paint();
}

function openPanel(title: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'panel';
  el.innerHTML = `
    <div class="sheet__head"><h2>${escapeHtml(title)}</h2><button class="plain" data-close>返回</button></div>
    <div class="sheet__body" id="panel-body"></div>`;
  document.body.appendChild(el);
  /* 退场也要过渡（160ms 干脆），不能直接 remove —— 那就是硬切 */
  el.querySelector('[data-close]')!.addEventListener('click', () => {
    el.classList.add('is-off');
    window.setTimeout(() => el.remove(), 160);
  });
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
    body.innerHTML = items.map((it: any, i: number) => {
      const [a, b] = line(it);
      return `<div class="row${staggerCls(i)}"${staggerVar(i)}><span class="row__name">${escapeHtml(a)}</span><span class="row__meta">${escapeHtml(b)}</span></div>`;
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

  /* `swap=true` ⇒ 整批词都是新的（换一批 / 换配方），让它们依次落位。
     单换一项走下面的定向更新，不重建 DOM —— 重建会把 120ms 的颜色过渡顶掉。 */
  const paint = (swap = false): void => {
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
              <div class="insp-item__word${swap ? ' is-in' : ''}"${swap ? ` style="animation-delay:${i * 18}ms"` : ''}>${escapeHtml(x.word)}</div>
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
        paint(true);
      });
    });
    /* 点分类标签 = 锁 / 解锁（锁住的项，别的操作都不会换它）
       ⚠️ 只改这一个按钮，不整块重画：重画的话「鼓一下」和 120ms 颜色过渡都会被新元素顶掉 */
    body.querySelectorAll<HTMLElement>('[data-catlock]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.catlock);
        const it = combo[idx];
        if (!it) return;
        if (locks.has(it.cat)) locks.delete(it.cat);
        else locks.set(it.cat, it.word);
        const on = locks.has(it.cat);
        b.classList.toggle('is-locked', on);
        b.innerHTML = `${on ? '🔒 ' : ''}${escapeHtml(it.group)} · ${escapeHtml(it.cat)}`;
        popKey(b);
      });
    });
    /* 右边那个「换」只换这一项；这一项锁住了就不换。
       旧词往下淡出 120ms → 换字 → 新词从上落位 160ms（docs/MOTION-2026-12-08.md §2） */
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
        const wordEl = b.closest('.insp-item')?.querySelector<HTMLElement>('.insp-item__word');
        if (!wordEl) { paint(); return; }
        wordEl.classList.remove('is-in');
        wordEl.classList.add('is-out');
        window.setTimeout(() => {
          wordEl.textContent = w;
          wordEl.classList.remove('is-out');
          void wordEl.offsetWidth;
          wordEl.classList.add('is-in');
          window.setTimeout(() => wordEl.classList.remove('is-in'), 420);
        }, 120);
      });
    });
    document.getElementById('insp-again')?.addEventListener('click', () => {
      combo = recipe === 'any' ? rollAny(combo, locks) : roll(recipe, locks);
      paint(true);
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
        /* 只改这一个按钮：状态色过渡 + 鼓一下（整块重画会被新元素顶掉，什么都看不见） */
        b.classList.toggle('is-on', locked.has(i));
        b.textContent = locked.has(i) ? '锁' : '换';
        popKey(b);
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
  /* 画一次装进 render()：删一条就地重画 —— 原来删一条又 openPanel 一层，
     面板越叠越多（关掉最上面那层才露出下面那层，还会一起进场）。 */
  const render = (): void => {
    const list = (() => {
      try { return JSON.parse(localStorage.getItem('lk-inspire-saves') || '[]'); } catch (e) { return []; }
    })() as { at: number; combo: { group: string; cat: string; word: string }[] }[];
    if (!list.length) {
      body.innerHTML = `<div class="empty">还没收藏过</div>`;
      return;
    }
    body.innerHTML = list.slice().reverse().map((s, i) => `
      <div class="insp-save${staggerCls(i)}"${staggerVar(i)}>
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
        render();
      });
    });
  };
  render();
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
    q.oninput = () => { query = q.value.trim(); renderView(false); syncSearchClear(); };
    syncSearchClear();       /* 程序里改了 query（面包屑 / 清空）也要同步那个 × */
  }
  const vw = document.getElementById('vw') as HTMLElement | null;
  if (vw) vw.onclick = () => { codexView = codexView === 'list' ? 'graph' : 'list'; renderView(); };
  bindCrumbs(box);
  const pane = document.getElementById('pane') as HTMLElement;
  if (codexView === 'list') {
    pane.innerHTML = listHtml();
    bindRows(pane);
    animateNewHits(pane);
  } else {
    void renderGraph(pane);
  }
}

/* ── 搜索的动效（打字时不能闪，所以只给"新出现的命中行"播进场）──
   每敲一个字都会重画整个结果列表；如果给整块加淡入，会一直在闪。
   做法：记住上一批命中的 id，只给这一批**新增**的行加 is-stagger；
   消失的行不播 —— 它是"筛掉"，留在原位的行不动，看起来就是列表在收窄，不是硬切。 */
let lastHitIds = '';

function animateNewHits(pane: HTMLElement): void {
  const q = query.trim();
  if (!q) { lastHitIds = ''; return; }
  const prev = new Set(lastHitIds ? lastHitIds.split('|') : []);
  let n = 0;
  pane.querySelectorAll<HTMLElement>('.hit').forEach((h) => {
    if (!prev.has(h.dataset.id || '')) {
      /* 只给前 12 行播（跟列表一样的上限），后面的直接出现 */
      if (n < 12) {
        h.classList.add('is-stagger');
        h.style.setProperty('--i', String(n));
      }
      n++;
    }
  });
  lastHitIds = [...pane.querySelectorAll<HTMLElement>('.hit')].map((h) => h.dataset.id || '').join('|');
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
      return '<div class="empty">手机这份还没有数据<br />去「设置 → 对账」点「电脑 → 手机（整份）」拉一份，或者直接让 AI 建。</div>';
    }
    return names.map((n, i) => folderRow(n, n, `${countWorld(n)} 条`, '', i)).join('');
  }

  const list = filtered();
  const subs = q ? [] : subFolders();
  if (!subs.length && !list.length) {
    return `<div class="empty">${q ? '没搜到' : '这里还没有条目'}</div>`;
  }

  /* 第一百八十七轮：列表最上面固定一个「…」返回上一级（只在非根层出现，搜索时不出现）。
     它是文件夹图标但名字就是三个点，位置固定不参与排序 —— 一眼就是「往上走」。 */
  const upRow = (!q && folder)
    ? folderRow('...', folder.split('/').slice(0, -1).join('/'), '', 'up', 0)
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

  const base = upRow ? 1 : 0;
  return upRow + items.map((it, i) => (it.dir
    ? folderRow(it.name, it.path, it.meta, '', base + i)
    : q ? hitRow(it.e) : `<div class="row${staggerCls(base + i)}"${staggerVar(base + i)} data-id="${escapeHtml(it.e.id)}">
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

/** 列表行的入场：只给**前 12 行**加（再多一起动会拖慢，见 docs/MOTION-2026-12-08.md §3）。
 *  `--i` 是错开序号，没有这个类 = 不播动画。 */
function staggerCls(i: number): string { return i < 12 ? ' is-stagger' : ''; }
function staggerVar(i: number): string { return i < 12 ? ` style="--i:${i}"` : ''; }

/** 按一下鼓一下（160ms，见 docs/MOTION-2026-12-08.md §5）—— 锁 / 收藏这类切换按钮的触感反馈 */
function popKey(el: HTMLElement): void {
  el.classList.remove('is-pop');
  void el.offsetWidth;                    /* 强制 reflow，同一个类加回去才会重播 */
  el.classList.add('is-pop');
  window.setTimeout(() => el.classList.remove('is-pop'), 220);
}

function folderRow(name: string, path: string, meta: string, kind = '', idx = 0): string {
  return `
    <div class="folder${kind ? ' folder--' + kind : ''}${staggerCls(idx)}"${staggerVar(idx)} data-folder="${escapeHtml(path)}">
      ${ICO_FOLDER}
      <span class="folder__name">${escapeHtml(name)}</span>
      ${meta ? `<span class="folder__meta">${escapeHtml(meta)}</span>` : ''}
      <span class="folder__go" aria-hidden="true">›</span>
    </div>`;
}

function bindRows(root: HTMLElement): void {
  const list = filtered();
  const open = (id: string | undefined, el?: Element) => {
    const e = list.find((x) => x.id === id);
    if (e) openDoc(e, query.trim() || undefined, el);
  };
  root.querySelectorAll<HTMLElement>('.row').forEach((row) => {
    row.addEventListener('click', () => open(row.dataset.id, row));
  });
  root.querySelectorAll<HTMLElement>('.hit').forEach((hit) => {
    hit.addEventListener('click', () => open(hit.dataset.id, hit));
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
    if (e) {
      /* 第二下：进去。锚点用点在画布上的位置（换算成视口坐标），文档从这里长出来 */
      const cr = cv.getBoundingClientRect();
      openDoc(e, undefined, { x: p.x + cr.left, y: p.y + cr.top });
    }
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
  let cardIdx = 0;                       /* 跨年份的连续序号：错开只给前 12 张卡 */
  box.innerHTML = `
    <div class="tl">
      <div class="tl__rail">${years.map((y) => `<button class="tl__tick" data-y="${y}">${fmtYear(y)}</button>`).join('')}</div>
      <div class="tl__flow" id="flow">
        ${years.map((y) => `
          <section class="tl__grp" data-y="${y}">
            <h3 class="tl__year">${fmtYear(y)}</h3>
            ${(groups.get(y) || []).map((n) => `
              <article class="tl__card${staggerCls(cardIdx)}"${staggerVar(cardIdx++)} data-id="${escapeHtml(n.id)}">
                <div class="tl__title">${escapeHtml(n.name)}</div>
                <div class="tl__meta">${escapeHtml([n.timeline, n.type].filter(Boolean).join(' · '))}</div>
              </article>`).join('')}
          </section>`).join('')}
      </div>
    </div>`;
  box.querySelectorAll<HTMLElement>('.tl__card').forEach((card) => {
    card.addEventListener('click', () => {
      const e = nodes.find((x) => x.id === card.dataset.id);
      if (e) openDoc(e, undefined, card);
    });
  });
  box.querySelectorAll<HTMLElement>('.tl__tick').forEach((t) => {
    t.addEventListener('click', () => {
      const target = box.querySelector<HTMLElement>(`.tl__grp[data-y="${t.dataset.y}"]`);
      const flowEl = box.querySelector<HTMLElement>('#flow');
      scrollWithin(flowEl, target, 'start', true);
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
    const rail = box.querySelector<HTMLElement>('.tl__rail');
    scrollWithin(rail, ticks.find((t) => t.dataset.y === y) ?? null, 'nearest');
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

/* ── 文档页的进场 / 换条目（动效见 docs/MOTION-2026-12-08.md §4）── */

type DocAnchor = { left: number; top: number; width: number; height: number } | null;

/** 锚点：点的那一行（拿它的 rect）；画布上点选的节点只有一个坐标，就给它一撮 52×52 */
function anchorRect(a?: Element | { x: number; y: number } | null): DocAnchor {
  if (!a) return null;
  if (!('getBoundingClientRect' in a)) {
    const p = a as { x: number; y: number };
    return { left: p.x - 26, top: p.y - 26, width: 52, height: 52 };
  }
  const r = (a as Element).getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/** 从点的那一行"放大到全屏"：先把整页压成那一行的大小，下一帧归位。
 *  标题/正文直接藏起来（inline opacity 0，别用 CSS 类 —— 类会让它先在 1 上闪一帧再淡出），
 *  等放大走完 120ms 再淡进来。 */
function expandSheetFrom(rect: DocAnchor): void {
  const sheet = document.getElementById('sheet') as HTMLElement | null;
  if (!sheet || !rect || rect.width < 4 || rect.height < 4) return;   /* 没锚点 ⇒ 交给 CSS 默认进场 */
  const W = Math.max(1, window.innerWidth);
  const H = Math.max(1, window.innerHeight);
  const sx = Math.max(0.04, rect.width / W);
  const sy = Math.max(0.04, rect.height / H);
  const parts = [
    sheet.querySelector('.sheet__head') as HTMLElement | null,
    sheet.querySelector('.sheet__body') as HTMLElement | null,
  ].filter(Boolean) as HTMLElement[];
  for (const n of parts) { n.style.transition = 'none'; n.style.opacity = '0'; }

  sheet.style.opacity = '0.4';            /* 半透明地长出来：下面的列表透过去，不然中途会黑一屏 */
  sheet.style.transition = 'none';
  sheet.style.transformOrigin = '0 0';
  sheet.style.transform = `translate(${rect.left}px, ${rect.top}px) scale(${sx}, ${sy})`;
  /* 两帧：第一帧让浏览器先认下"压成一行"这个状态，第二帧再改成归位，否则会跳一帧 */
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      sheet.style.transition = 'transform var(--t-in) var(--ease-in), opacity var(--t-in) var(--ease-in)';
      sheet.style.transform = 'none';
      sheet.style.opacity = '1';
      window.setTimeout(() => {
        for (const n of parts) {
          n.style.transition = 'opacity var(--t-in) var(--ease-in)';
          n.style.opacity = '1';
        }
      }, 80);
      window.setTimeout(() => {
        sheet.style.transition = '';
        sheet.style.transform = '';
        sheet.style.transformOrigin = '';
        sheet.style.opacity = '';
        for (const n of parts) { n.style.transition = ''; n.style.opacity = ''; }
      }, 400);
    });
  });
}

/** 文档已经开着、只是换了条目（点双链 / 返回）：正文淡一下，别硬切。 */
function crossFadeDoc(): void {
  const db = document.getElementById('db') as HTMLElement | null;
  if (!db) return;
  db.style.transition = 'none';
  db.style.opacity = '0';
  requestAnimationFrame(() => {
    db.style.transition = 'opacity var(--t-in) var(--ease-in)';
    db.style.opacity = '1';
    window.setTimeout(() => { db.style.transition = ''; db.style.opacity = ''; }, 260);
  });
}

function showDoc(e: Entry, anchor?: Element | { x: number; y: number } | null): void {
  const sheet = document.getElementById('sheet') as HTMLElement;
  const wasOpen = sheet.classList.contains('is-on');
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
  /* 进场：从列表行点进来 ⇒ 从那一行长到全屏；已经开着 ⇒ 正文淡一下 */
  if (!wasOpen) {
    sheet.classList.add('is-on');
    expandSheetFrom(anchorRect(anchor));
  } else {
    crossFadeDoc();
  }
}

/** 从列表点进来：栈清空。`hit` = 从搜索结果进来的话，把命中的词卷到眼前；
 *  `anchor` = 点的那一行（文档从这个位置放大到全屏）。 */
function openDoc(e: Entry, hit?: string, anchor?: Element | { x: number; y: number } | null): void {
  docStack = [];
  showDoc(e, anchor);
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
  const sheet = document.getElementById('sheet') as HTMLElement;
  /* 万一是刚展开就关（内联 transform/opacity 还在），先清掉，否则退场过渡会被内联样式压住 */
  sheet.style.transition = '';
  sheet.style.transform = '';
  sheet.style.transformOrigin = '';
  sheet.style.opacity = '';
  sheet.classList.remove('is-on');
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
  (document.getElementById('say') as HTMLTextAreaElement | null)?.focus();
}
function closeChat(): void {
  closeSessDrawer();
  document.getElementById('chat')?.classList.remove('is-on');
  document.getElementById('cmask')?.classList.remove('is-on');
}

/* ── 安卓返回键（第三百三十一轮）──
   规则跟界面上的「返回 / 关闭」完全一致，按当前层从外往里退：
   设置面板 → 会话抽屉 → 文档（含双链跳转栈）→ AI 抽屉 → 退出应用。
   ⚠️ 只有装在 APK 里才有这个事件（浏览器里 Capacitor.isNativePlatform() 是 false）。
   ⚠️ Capacitor 6 起**不接管**返回键就必须自己处理，否则按了没反应（Android 会把 Activity 退掉）；
      这里也兜住了"退到底再按 = 退出应用"的语义。 */
/** 返回键怎么退（第三百三十一轮加，第三百三十九轮补全）：
 *  对话框 → 浮层面板 → 设置 → 会话抽屉 → 文档（双链栈一层层退）→ AI 抽屉 →
 *  **设定库子目录上一级** → **清搜索** → 退出应用。
 *  返回 true = 已经处理掉，false = 退到底了（调用方去 exitApp）。
 *  ⚠️ 抽成独立函数是为了能测：装成 APK 才有原生事件，浏览器里没法按返回键。 */
function handleBack(): boolean {
  const isOn = (id: string): boolean => !!document.getElementById(id)?.classList.contains('is-on');
  const clearQuery = (): void => {
    query = '';
    const qIn = document.getElementById('q') as HTMLInputElement | null;
    if (qIn) { qIn.value = ''; syncSearchClear(); }
  };
  /* 0) 自绘输入/确认框 */
  const dlg = document.querySelector('.dlg.is-on');
  if (dlg) { (dlg.querySelector('[data-no]') as HTMLElement | null)?.click(); return true; }
  /* 0b) 消息长按菜单（第三百七十轮：返回键先关它，别直接退抽屉） */
  if (document.querySelector('.mmenu')) { closeMsgMenu(); return true; }
  /* 1) 浮层面板（收藏 / 灵感 / 回收站 / 备份 / 结构体…） */
  const panel = document.querySelector('.panel:not(.is-off)');
  if (panel) { (panel.querySelector('[data-close]') as HTMLElement | null)?.click(); return true; }
  /* 2) 设置面板 */
  if (isOn('cfg')) { document.getElementById('cfg')?.classList.remove('is-on'); return true; }
  /* 3) 会话抽屉 */
  if (isOn('sdrawer')) { closeSessDrawer(); return true; }
  /* 4) 文档面板（有双链栈就先退一层） */
  if (isOn('sheet')) { docUp(); return true; }
  /* 5) AI 抽屉 */
  if (isOn('chat')) { closeChat(); return true; }
  /* 6) 设定库在子目录里 ⇒ 上一级（跟列表顶上那个「…」一样）。
        ⚠️ 以前漏了这层：进「第一世界/地理」按返回直接退应用（用户 2026-12-09 报的） */
  if (tab === 'codex' && folder) {
    folder = folder.split('/').slice(0, -1).join('/');
    clearQuery();
    renderView();
    return true;
  }
  /* 7) 搜索框里还有字 ⇒ 先清搜索 */
  if (query) { clearQuery(); renderView(); return true; }
  return false;
}

/* ── 拖到列表边缘的回弹（第三百七十五轮）──
   只接管"已经到顶/到底还继续拖"的那一段：**不 preventDefault、不拦滚动**，
   只是把那个容器轻轻拉开一点（最多 26px），松手弹回。
   覆盖聊天列表和设定库/文件列表（`.msgs` / `.list` / `.fill` / 面板正文）。 */
const BOUNCE_MAX = 26;
const BOUNCE_K = 0.36;
let bounceEl: HTMLElement | null = null;
let bounceFrom = 0;
let bounceDir = 0;

function settleBounce(): void {
  const el = bounceEl;
  bounceEl = null;
  if (!el) return;
  el.style.transition = 'transform 340ms cubic-bezier(.34, 1.56, .64, 1)';
  el.style.transform = '';
  window.setTimeout(() => { el.style.transition = ''; }, 380);
}

function initEdgeBounce(): void {
  const SEL = '.msgs, .list, .fill, .sheet__body';
  document.addEventListener('touchstart', (ev) => {
    if (ev.touches.length !== 1) { settleBounce(); return; }
    const t = ev.target as Element | null;
    const el = t && t.closest ? t.closest<HTMLElement>(SEL) : null;
    if (!el) return;
    const atTop = el.scrollTop <= 0;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    if (!atTop && !atBottom) return;
    bounceEl = el;
    bounceFrom = ev.touches[0].clientY;
    bounceDir = atTop ? 1 : -1;      /* 顶部往下拖 = 1；底部往上拖 = -1 */
    el.style.transition = 'none';
  }, { passive: true });

  document.addEventListener('touchmove', (ev) => {
    if (!bounceEl || ev.touches.length !== 1) return;
    const out = (ev.touches[0].clientY - bounceFrom) * bounceDir;   /* 朝外的位移 */
    if (out <= 0) { bounceEl.style.transform = ''; return; }
    const over = Math.min(BOUNCE_MAX, out * BOUNCE_K);
    bounceEl.style.transform = `translateY(${(over * bounceDir).toFixed(1)}px)`;
  }, { passive: true });

  document.addEventListener('touchend', settleBounce, { passive: true });
  document.addEventListener('touchcancel', settleBounce, { passive: true });
}

async function initBackButton(): Promise<void> {
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (!Capacitor.isNativePlatform()) return;
    const { App } = await import('@capacitor/app');
    await App.addListener('backButton', ({ canGoBack }) => {
      void canGoBack;
      if (handleBack()) return;
      void App.exitApp();
    });
  } catch (e) { /* 没装插件 / 不是原生环境：什么都不做 */ }
}

/* ── 加载 ── */
async function load(force = false): Promise<void> {
  if (!force && state) return;

  await hydrateVault();

  /* 手机这份**是它自己的**：只认 OWN_KEY。
     电脑那份不自动跟 —— 要拿下来就手动点「对账 → 电脑 → 手机（整份）」。 */
  const own = loadOwnState();
  if (own) {
    state = own;
  } else if (wantLocal()) {
    /* 离线资料：直接用本地那份 md 现算，不发请求 */
    if (!localFiles) {
      const snap = loadVaultSnapshot();
      if (snap) localFiles = snap.files;
    }
    if (!localFiles) { renderLogin(); return; }
    state = parseVault(localFiles) as unknown as State;
  } else {
    /* 还没从电脑拉过：就是一空世界的手机端，照样能进、能让 AI 建 */
    state = { ok: true, generatedAt: Date.now(), worlds: [] } as State;
  }

  graphCache = null;
  applyTheme(state.theme);
  /* 只有**第一次**装外壳时才画对话。
     切屏回来（visibilitychange）也会走 load() —— 那时候对话根本没变，
     重画一次不但没必要，还会跟正在进行的逐字输出抢同一个容器，看着就是「消息两遍」。
     用户 2026-12-08 报的就是这个。 */
  const firstPaint = !document.getElementById('view');
  if (firstPaint) renderShell();
  syncTabs();          /* 世界下拉由 mountPicker 画（换过数据源要重挂） */
  renderView();
  paintSessionName();
  if (firstPaint) renderMsgs();
}

/* ── 给 AI 发文件（第三百二十七轮）──
   文本（.md/.txt/…）直接读进来拼在消息前面，AI 拿它建条目；
   图片先压到 ≤1280px 的 JPEG（省 token），再按"能不能读图"决定发不发。
   ⚠️ 图片只喂给模型看，**不落库**（手机那份是 JSON，塞图片会撑爆 localStorage）。 */
interface Attachment { id: string; name: string; kind: 'text' | 'image'; text?: string; dataUrl?: string; size: number }

let atts: Attachment[] = [];

/** 这个模型能不能读图：设置里显式选了就用它，否则按模型名猜（猜不出就当不能，省得发出去报错） */
function modelSeesImages(cfg?: AiCfg, model?: string): boolean {
  const c = cfg || loadCfg();
  if (c.vision === true) return true;
  if (c.vision === false) return false;
  const m = String(model || c.model || '').toLowerCase();
  if (/(^|[-_/])(vl|vision|omni)([-_/]|$)/.test(m)) return true;
  return /gpt-4o|gpt-4\.1|gpt-5|gemini|claude|qvq|qwen2\.5-vl|qwen3-vl|internvl|glm-4v|llava|pixtral/.test(m);
}

/** 这个模型要不要开"思考"：只给名字像推理模型的。
 *  以前每轮都发 `thinking + reasoning_effort: high`，而手机端是**非流式**、一轮一个完整请求，
 *  于是一个「查两条设定再回答」的对话会被串成几十秒（用户 2026-12-09：思考超级久）。 */
function wantsThinking(model?: string): boolean {
  const m = String(model || loadCfg().model || '').toLowerCase();
  return /reasoner|thinking|qwq|(^|[-_/])r1([-_/]|$)|(^|[-_/])o[13]([-_/]|$)/.test(m);
}

/** 图片压到最长边 1280、JPEG 0.82（够看清字，又不至于太大） */
async function shrinkImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('图片读不出来'));
      im.src = url;
    });
    const max = 1280;
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * k));
    const h = Math.max(1, Math.round(img.height * k));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d');
    if (!g) return '';
    g.drawImage(img, 0, 0, w, h);
    return cv.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderAtts(): void {
  const box = document.getElementById('atts');
  if (!box) return;
  if (!atts.length) { box.innerHTML = ''; box.style.display = 'none'; return; }
  box.style.display = 'flex';
  box.innerHTML = atts.map((a) => `<span class="att" data-id="${a.id}">`
    + (a.kind === 'image' && a.dataUrl ? `<img src="${a.dataUrl}" alt="" />` : '<b>文</b>')
    + `<i>${escapeHtml(a.name)}</i><em>×</em></span>`).join('');
  box.querySelectorAll<HTMLElement>('.att').forEach((el) => {
    el.addEventListener('click', () => {
      atts = atts.filter((a) => a.id !== el.dataset.id);
      renderAtts();
    });
  });
}

/** 选文件 → 读成附件（文本读文本、图片压成 dataURL） */
function pickAttachments(): void {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept = 'image/*,.md,.markdown,.txt,.csv,.json';
  inp.style.display = 'none';
  document.body.appendChild(inp);
  inp.addEventListener('change', async () => {
    const files = Array.from(inp.files || []);
    inp.remove();
    for (const f of files) {
      const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      if (f.type.startsWith('image/')) {
        try {
          const dataUrl = await shrinkImage(f);
          if (dataUrl) atts.push({ id, name: f.name, kind: 'image', dataUrl, size: f.size });
        } catch (e) { pushMsg('is-err', '这张图读不出来：' + f.name); }
      } else if (f.size > 2 * 1024 * 1024) {
        pushMsg('is-err', `「${f.name}」太大了（超过 2MB），先切小一点`);
      } else {
        try {
          const text = await f.text();
          atts.push({ id, name: f.name, kind: 'text', text, size: f.size });
        } catch (e) { pushMsg('is-err', '这个文件读不出来：' + f.name); }
      }
    }
    renderAtts();
  });
  inp.click();
}

/** 附件 → 拼进这一轮的消息：文本内联（截断），图片当 multimodal part */
function attachToMessage(raw: string): { text: string; images: string[] } {
  const texts = atts.filter((a) => a.kind === 'text');
  const images = atts.filter((a) => a.kind === 'image' && a.dataUrl).map((a) => String(a.dataUrl));
  let text = raw;
  if (texts.length) {
    const blocks = texts.map((a) => {
      const body = String(a.text || '');
      const cut = body.length > 12000 ? body.slice(0, 12000) + '\n…（后面截掉了）' : body;
      return `【附件：${a.name}】\n${cut}`;
    });
    text = blocks.join('\n\n') + (raw ? '\n\n' + raw : '');
  }
  return { text, images };
}

/* ── 对话（SSE）── */
let busy = false;

/** 往气泡区放一条。`fresh=false` 用于「整段历史重画」——重画是还原现场，不该再播一次进场。 */
function pushMsg(cls: string, text: string, fresh = true): HTMLElement | null {
  const box = document.getElementById('msgs');
  if (!box) return null;
  const el = document.createElement('div');
  el.className = 'msg ' + cls + (fresh ? ' is-fresh' : '');
  el.textContent = text;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  return el;
}

/** 手机此刻在看什么 —— 拼在每条消息前面，省得每次手动引用（第一百九十四轮）。
 *  在看某条文档 ⇒ 报它的路径；只在文件夹里 ⇒ 报文件夹路径。 */
function contextLine(): string {
  /* 在地图页点过位置 ⇒ 带上它（AI 才知道"这里"是哪） */
  if (tab === 'map' && mapPin) return `【地图位置：${mapPin.x.toFixed(2)}, ${mapPin.y.toFixed(2)}（0~1，左上到右下）】`;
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
      description: '读正文。一次可以传多个路径（paths，最多 6 条）—— 世界观大、内容互相牵扯时，把相关的几条一起读掉，省掉几轮往返。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '单条路径，形如「第一世界/_设定/地理/气候区/07-xxx.md」' },
          paths: { type: 'array', items: { type: 'string' }, description: '要一次读的多条路径（最多 6 条）' },
          offset: { type: 'number', description: '从第几个字开始（默认 0）。返回里说「还有 N 字没读」时用它接着读。' },
          limit: { type: 'number', description: '每条读多少字（默认 12000，多条时默认 5000，最大 20000）。' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'outline',
      description: '一眼看全貌：某个世界（或某个目录）下**所有条目**的路径 + 摘要。大世界观先调这个，再挑要读的。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '世界名或目录；空字符串 = 全部世界' },
        },
        required: [],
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
  {
    type: 'function',
    function: {
      name: 'map_add_marker',
      description: '在地图上标一个点。要么给 x/y（0~1 归一化，左上 0,0、右下 1,1），要么给 region（放进那个区域中心，可加 dx/dy 偏移）。',
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string', description: '标点什么名字' },
          x: { type: 'number', description: '横向位置 0~1（和 region 二选一）' },
          y: { type: 'number', description: '纵向位置 0~1（和 region 二选一）' },
          region: { type: 'string', description: '放进哪个区域（用区域名，read_map 能看到）' },
          dx: { type: 'number', description: '相对区域中心的横向偏移（0~1，默认 0）' },
          dy: { type: 'number', description: '相对区域中心的纵向偏移（0~1，默认 0）' },
          world: { type: 'string', description: '哪个世界，默认当前世界' },
        },
        required: ['label'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'map_draw_region',
      description: '在地图上圈一块区域（文化分区 / 势力范围）。points 是 0~1 归一化折线（至少 3 个点，会自动闭合）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '区域名' },
          points: { type: 'array', description: '[[x,y],…]，0~1', items: { type: 'array', items: { type: 'number' } } },
          fill: { type: 'string', description: '填充色（#rrggbb），不给就用主题色' },
          world: { type: 'string', description: '哪个世界，默认当前世界' },
        },
        required: ['name', 'points'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'map_draw_path',
      description: '在地图上画一条开放线（河流 / 山脊 / 路线）。points 是 0~1 归一化折线（至少 2 个点）。',
      parameters: {
        type: 'object',
        properties: {
          points: { type: 'array', description: '[[x,y],…]，0~1', items: { type: 'array', items: { type: 'number' } } },
          kind: { type: 'string', description: 'river / ridge / road，默认 river' },
          world: { type: 'string', description: '哪个世界，默认当前世界' },
        },
        required: ['points'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_maps',
      description: '列出各地图：名字、尺寸、标记/区域/路径各有几个。',
      parameters: {
        type: 'object',
        properties: { world: { type: 'string', description: '只看某个世界，空 = 全部' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'map_gen',
      description: '给地图生成一片大陆轮廓（确定性，同 seed 同形状）：写进该地图的矢量线 + 地形参数，手机和电脑都会画出来。'
        + '地图本来没有地理内容时用它；已有内容就别乱调（会覆盖矢量线）。',
      parameters: {
        type: 'object',
        properties: {
          world: { type: 'string', description: '哪个世界，空 = 当前世界' },
          name: { type: 'string', description: '地图名；空 = 该世界第一张图' },
          seed: { type: 'number', description: '随机种子（同种子同形状），默认 7' },
          continents: { type: 'number', description: '几块大陆，默认 1，最多 3' },
          style: { type: 'string', enum: ['continent', 'islands'], description: '大陆 / 群岛，默认 continent' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'field_at',
      description: '查某个地图位置的海拔（归一化 0~1，跟地图坐标系一致）：双线性插值，返回米和「海/陆」。'
        + '放港口、找山口、判断「这里是不是水」时用。可以先 field_load() 一次。',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: '横向 0~1（左→右）' },
          y: { type: 'number', description: '纵向 0~1（上→下）' },
        },
        required: ['x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'field_load',
      description: '把电脑上那张地图的**原始高程场**拉到手机里缓存（512×256、约 0.4 MB），'
        + '之后用 js 直接读 field.heights（Int16 米）+ field.prov（省 id，255=海）做真计算。'
        + '需要电脑那台灵框开着；拉过一次就存在手机里，离线也能用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'map_export',
      description: '把一张地图的原始数据导成 JSON（标记 / 区域 / 路径 / 矢量线 / 地形），给 js 工具做数据处理用。'
        + '不给 parts 就导全部；坐标保留两位小数。数据大时会截断并告诉你截了哪些。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '地图名（不给就看第一张）' },
          world: { type: 'string', description: '哪个世界，空 = 当前世界' },
          parts: { type: 'array', items: { type: 'string', enum: ['markers', 'regions', 'paths'] }, description: '只要哪几类' },
          limit: { type: 'number', description: '每类最多导多少条，默认 200' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_map',
      description: '读一张地图的元数据：尺寸、地形参数摘要、每个标记的名字和坐标、区域名、路径条数。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '地图名（不给就看第一张）' },
          world: { type: 'string', description: '哪个世界，空 = 当前世界' },
        },
        required: [],
      },
    },
  },
  /* ── 以下是写工具（第三百一十轮）──
     用户：手机侧所有工具都可以放开，AI 改就是改了，不用专门设计留痕。
     改动**只落在手机上这一份**（不影响电脑），见下面的 markOwned()。 */
  {
    type: 'function',
    function: {
      name: 'create_entity',
      description: '新建一条设定。不给 type 就放在「设定」类型下。新建的在手机这一份里。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '条目名字' },
          type: { type: 'string', description: '类型（角色 / 地理 / 组织 …），默认「设定」' },
          text: { type: 'string', description: '正文，可以留空之后再写' },
          world: { type: 'string', description: '放哪个世界，默认当前世界' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_doc',
      description: '整篇替换某条正文。要改一段请用 append_doc 或在正文里写全。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '条目路径（用 read/children/search 拿）' },
          text: { type: 'string', description: '新的全文' },
        },
        required: ['path', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_doc',
      description: '在某条正文末尾追加一段（自动空一行）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '条目路径' },
          text: { type: 'string', description: '要追加的正文' },
        },
        required: ['path', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_doc',
      description: '改正文里的**一小段**：给出 old（原文那一段，原样复制含标点换行）和 new（替换成什么，'
        + '空字符串=删掉）。改一段就用它，别用 set_doc 整篇重写。old 必须在正文里唯一；'
        + '报「出现 N 次」就多带几句上下文。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '条目路径' },
          old: { type: 'string', description: '要替换的原文片段（原样复制，含标点与换行）' },
          new: { type: 'string', description: '替换成什么；空字符串表示删掉这一段' },
        },
        required: ['path', 'old', 'new'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_entry',
      description: '给一条设定或事件改名（路径的最后一段跟着变）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '条目路径' },
          name: { type: 'string', description: '新名字' },
        },
        required: ['path', 'name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_entry',
      description: '删掉一条设定或事件。删了就没了，删之前想清楚。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '条目路径' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_node',
      description: '在时间线上新建一个事件。年份用历法下的原始年份（数字）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '事件标题' },
          year: { type: 'number', description: '年份，例如 315' },
          timeline: { type: 'string', description: '哪条时间线，默认这个世界现有的第一条' },
          text: { type: 'string', description: '正文/简述' },
          world: { type: 'string', description: '放哪个世界，默认当前世界' },
        },
        required: ['title', 'year'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_year',
      description: '改一个事件节点的年份。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '事件路径' },
          year: { type: 'number', description: '新年份' },
        },
        required: ['path', 'year'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'js',
      description: '跑一段 JavaScript 做数据处理（手机本地、离线）：算投影/拟合/距离/面积/统计都行。'
        + '没有网络、没有 DOM、没有文件，4 秒超时。'
        + '约定：把最终结果赋给 out（任意能 JSON.stringify 的值）；中间量用 console.log 看。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '要执行的 JS 源码（最后给 out 赋值）' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memo',
      description: '记协作层的东西（跨轮、跨会话都不会被压缩）：'
        + 'kind=thread 更新「正在讨论」（覆盖这一条）；kind=memory 记长期事实/偏好（定下来的方案、用户的习惯）；'
        + 'kind=todo 记一条待讨论；kind=todo_done 勾掉一条（给 text 或 index）。'
        + '⚠️ 别把设定正文抄进来，那些在库里，要读就 read。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['thread', 'memory', 'todo', 'todo_done'], description: '记到哪一块' },
          text: { type: 'string', description: '内容（thread/memory/todo 必填；todo_done 可以直接用 index 定位）' },
          index: { type: 'number', description: 'todo_done 时用：待讨论里的第几条（从 1 开始）' },
        },
        required: ['kind'],
      },
    },
  },
];

/** 所有条目摊平成一维。
 *  ⚠️ `e.path` **已经带世界名**（如 `元设定/_设定/设定/世界与物种.md`），
 *  这里**不能**再拼一次 —— 原来拼成 `元设定/元设定/_设定/...`，
 *  AI 拿到的路径全是双份前缀，越查越乱、最后干脆一直要工具不给答案。 */
function allEntries(): (Entry & { world: string })[] {
  const out: (Entry & { world: string })[] = [];
  for (const w of state?.worlds || []) {
    for (const e of w.entries || []) {
      const p = String(e.path || '');
      /* 没带世界名的（老数据）才补上 */
      out.push({ ...e, world: w.name, path: p.startsWith(w.name + '/') || !p ? p : `${w.name}/${p}` });
    }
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

/* ── 手机自己那一份（第三百一十轮）──
   用户原话：手机侧所有工具都可以放开，毕竟是 AI 改，留痕什么的几乎不需要特意设计。
   所以这里**不做改动日志、不做撤回**：AI 一写就直接改 `state`，并把整份存到本机
   （`localStorage`），`load()` 以后优先用它 —— 这份就是手机自己的世界，不跟电脑自动对齐。
   想让手机重新跟电脑对齐：AI 设置里「丢掉手机这份」。 */
/* ── 搜索历史 + 收藏（第三百三十四轮）──
   搜索历史：最近 10 条，只在「真搜了」的时候记（停手 900ms 或按回车），不是每敲一个字都记。
   收藏：存 `{ path, name }` —— 路径可能为空（老数据），那就按名字认。 */
function qHist(): string[] {
  try {
    const a = JSON.parse(localStorage.getItem(QHIST_KEY) || '[]');
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : [];
  } catch (e) { return []; }
}

function pushQHist(q: string): void {
  const v = q.trim();
  if (v.length < 2) return;
  const list = qHist().filter((x) => x !== v);
  list.unshift(v);
  try { localStorage.setItem(QHIST_KEY, JSON.stringify(list.slice(0, 10))); } catch (e) { /* 无痕 */ }
}

function favs(): { path: string; name: string }[] {
  try {
    const a = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
    return Array.isArray(a) ? a.filter((x) => x && typeof x.name === 'string') : [];
  } catch (e) { return []; }
}

function isFav(e: Entry | null): boolean {
  if (!e) return false;
  return favs().some((f) => (f.path && e.path && f.path === e.path) || f.name === e.name);
}

function toggleFav(e: Entry | null): boolean {
  if (!e) return false;
  const list = favs();
  const i = list.findIndex((f) => (f.path && e.path && f.path === e.path) || f.name === e.name);
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ path: String(e.path || ''), name: e.name });
  try { localStorage.setItem(FAV_KEY, JSON.stringify(list.slice(0, 200))); } catch (err) { /* 无痕 */ }
  paintFav();
  return i < 0;
}

/** 把当前这条导出成 .md（第三百三十五轮）：标题 + 一行元信息 + 正文，够拿去分享/贴别处 */
function exportDoc(e: Entry | null): void {
  if (!e) return;
  const meta = [e.type, e.timeline, e.year !== undefined ? `${e.year} 年` : ''].filter(Boolean).join(' · ');
  /* 电脑那边带下来的 text 前面有 #正文： 那行，导出时去掉 */
  const body = normDoc(String(e.text || ''));
  const md = [`# ${e.name}`, meta ? `\n> ${meta}` : '', body ? `\n${body}` : ''].filter(Boolean).join('\n') + '\n';
  try {
    const a = document.createElement('a');
    a.download = `${safeFile(e.name)}.md`;
    a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  } catch (err) { pushMsg('is-err', '导出失败：' + (err instanceof Error ? err.message : String(err))); }
}

/** 文档面板上那颗星跟着当前条目走 */
function paintFav(): void {
  const b = document.getElementById('dfav');
  if (!b) return;
  const on = isFav(curDoc as Entry | null);
  b.textContent = on ? '★' : '☆';
  b.classList.toggle('is-on', on);
}

const OWN_KEY = 'lk-phone-own-v1';
/* 对账基线：手机这份**第一次**跟电脑分家时那一刻的样子。
   有了它才知道"手机这边改了什么、电脑那边改了什么"（不然只能看出两边不一样，说不清谁改的）。 */
const BASE_KEY = 'lk-phone-base-v1';
/* 跨轮记忆（第三百八十五轮）：全局一份。**不进消息历史**，所以压缩碰不到它。
   存"协作层"（偏好 / 已定的方案 / 待讨论），不是设定内容 —— 那些在库里，AI 自己 read。 */
const MEM_KEY = 'lk-memo-v1';

interface MemoTodo { id: string; text: string; done: boolean }
interface Memo { memory: string[]; thread: string; todo: MemoTodo[]; updatedAt: number }

const emptyMemo = (): Memo => ({ memory: [], thread: '', todo: [], updatedAt: 0 });

function loadMemo(): Memo {
  const m = idb.get<Memo>(MEM_KEY);
  if (!m || typeof m !== 'object') return emptyMemo();
  return {
    memory: Array.isArray(m.memory) ? m.memory.filter((x) => typeof x === 'string') : [],
    thread: typeof m.thread === 'string' ? m.thread : '',
    todo: Array.isArray(m.todo) ? m.todo.filter((x) => x && typeof x.text === 'string')
      .map((x) => ({ id: String(x.id || ''), text: String(x.text), done: !!x.done })) : [],
    updatedAt: Number(m.updatedAt) || 0,
  };
}

function saveMemo(m: Memo): void {
  m.updatedAt = Date.now();
  void idb.put(MEM_KEY, m);
}

/** 拼进系统提示的那一段（没内容就不拼） */
function memoText(): string {
  const m = loadMemo();
  const open = m.todo.filter((t) => !t.done);
  const parts: string[] = [];
  if (m.thread) parts.push('正在讨论：' + m.thread);
  if (m.memory.length) parts.push('记忆：\n' + m.memory.map((x, i) => `  ${i + 1}) ${x}`).join('\n'));
  if (open.length) parts.push('待讨论：\n' + open.map((t, i) => `  ${i + 1}) ${t.text}`).join('\n'));
  if (!parts.length) return '';
  return '\n\n【跨轮记忆（不会被压缩；要改就用 memo 工具）】\n' + parts.join('\n');
}

/** 启动时把两份数据从 IndexedDB 灌进内存（顺便把旧的 localStorage 数据搬过来）。
 *  第三百二十九轮：以前整份 JSON 塞 localStorage（500KB、每次写都要 stringify 一遍），
 *  换成 IndexedDB 后**直接存对象**，写入量小、上限也大。 */
async function hydratePhoneStore(): Promise<void> {
  await idb.hydrate([OWN_KEY, BASE_KEY, MEM_KEY, VAULT_KEY]);   /* 离线资料也一起灌（第三百三十七轮） */
}

function validState(v: unknown): State | null {
  const s = v as State | null;
  return s && Array.isArray(s.worlds) ? s : null;
}


function loadBaseState(): State | null {
  return validState(idb.get<State>(BASE_KEY));
}

function setBaseState(st: State | null): void {
  if (!st) { void idb.del(BASE_KEY); return; }
  void idb.put(BASE_KEY, st);
}

/** 第一次写之前把"分家那一刻"记下来（已经有了就不动） */
function ensureBase(pre: State): void {
  if (idb.has(BASE_KEY)) return;
  setBaseState(pre);
}

function loadOwnState(): State | null {
  return validState(idb.get<State>(OWN_KEY));
}

function saveOwnState(): void {
  if (!state) return;
  void idb.put(OWN_KEY, { ...state, generatedAt: Date.now() });
}

function hasOwnState(): boolean {
  return idb.has(OWN_KEY);
}

function dropOwnState(): void {
  void idb.del(OWN_KEY);
  void idb.del(BASE_KEY);
}

/** 写完一件事之后统一的收尾：标成"手机自己那份"、存本机、重画 */
function afterWrite(): void {
  if (state) { state.generatedAt = Date.now(); state.ok = true; }
  saveOwnState();
  graphCache = null;
  renderView();
  if (turnOpen && turnSnapshot) turnCount++;      /* 这一轮改了几处（撤销浮窗用） */
}

/* ── 本轮撤销（第三百一十一轮）──
   用户：AI 对文件做出的改动要留一个撤销 —— 底部一个提示浮窗，后面接「撤销」，点一下撤掉本轮改动。
   做法：**改之前**拍一张整份 state 的快照（一轮最多拍一次），这一轮结束时如果改过东西，
   底部浮一条「改了 N 处 · 撤销」；点撤销 = 还原快照（连同"手机自己那份"的存在状态一起还原）。
   不做逐条历史，就这一张快照 —— 够用，也简单。 */
let turnSnapshot: { state: State; owned: boolean } | null = null;
let turnOpen = false;
let turnCount = 0;
let undoToastEl: HTMLElement | null = null;
let undoTimer = 0;

/** 一轮 AI 对话开始（sayDirect 里调） */
function beginTurn(): void {
  turnOpen = true;
  turnSnapshot = null;
  turnCount = 0;
  hideUndoToast();
}

/** 改之前拍快照（写工具进来时调；失败的那次不算改动） */
function beforeWrite(): void {
  if (!turnOpen || turnSnapshot || !state) return;
  turnSnapshot = {
    state: JSON.parse(JSON.stringify(state)) as State,
    owned: hasOwnState(),
  };
  /* 第一次跟电脑分家：这一份就是"分家那一刻"，对账要拿它当基线 */
  ensureBase(turnSnapshot.state);
}

/** 一轮结束：有改动就浮撤销条 */
function endTurn(): void {
  turnOpen = false;
  if (!turnSnapshot || !turnCount) { turnSnapshot = null; turnCount = 0; return; }
  showUndoToast(turnCount);
}

function hideUndoToast(fade = false): void {
  window.clearTimeout(undoTimer);
  const el = undoToastEl;
  if (!el) return;
  undoToastEl = null;
  if (!fade) { el.remove(); return; }
  /* 自己收的时候淡出（退场 160ms），别"啪"地消失 */
  el.classList.remove('is-on');
  window.setTimeout(() => el.remove(), 220);
}

function showUndoToast(n: number): void {
  hideUndoToast();
  const chat = document.getElementById('chat');
  const host: HTMLElement = (chat && chat.classList.contains('is-on') ? chat : document.body) as HTMLElement;
  const el = document.createElement('div');
  el.className = 'undo';
  el.innerHTML = `<span class="undo__t">改了 ${n} 处</span><button class="plain undo__b" id="undoBtn">撤销</button>`;
  host.appendChild(el);
  undoToastEl = el;
  requestAnimationFrame(() => el.classList.add('is-on'));
  el.querySelector('#undoBtn')!.addEventListener('click', () => undoThisTurn());
  undoTimer = window.setTimeout(() => hideUndoToast(true), 6000);   /* 出现 6 秒自己收 */
}

function undoThisTurn(): void {
  if (!turnSnapshot) return;
  const snap = turnSnapshot;
  turnSnapshot = null;
  turnCount = 0;
  state = snap.state;
  if (snap.owned) saveOwnState(); else dropOwnState();
  graphCache = null;
  renderView();
  hideUndoToast();
  pushMsg('is-note', '已撤销本轮改动');
}

function curWorldName(): string {
  /* 在某个世界里 ⇒ 用它；在根目录 ⇒ 用上次进过的那个世界（activeWorld），
     别退回"按名字排序第一个"—— 那样在根目录新建会掉进「元设定」。 */
  return codexWorld() || state?.worlds[activeWorld]?.name || worldNames()[0] || '第一世界';
}

/** 正在浏览某个类型目录（`世界/类型/…`，界面上的路径不带 `_设定`）时，新建默认落在这个类型下 */
function curType(): string {
  const parts = folder.split('/').filter(Boolean);
  if (parts.length >= 2) {
    /* 第一世界/地理 → 地理；第一世界/地理/气候区 → 气候区（更深就取最后一段） */
    const seg = parts[parts.length - 1];
    if (seg && seg !== '_设定') return seg;
  }
  return '设定';
}

function ensureWorld(name: string): World {
  if (!state) state = { ok: true, generatedAt: Date.now(), worlds: [] } as State;
  let w = state.worlds.find((x) => x.name === name);
  if (!w) { w = { name, entries: [] }; state.worlds.push(w); }
  return w;
}

/** 按路径找**真身**（不是 allEntries() 里的副本），写工具要用它 */
function findEntryRef(path: string): { world: World; e: Entry } | null {
  const p = String(path || '').trim();
  if (!p) return null;
  for (const w of state?.worlds ?? []) {
    for (const e of w.entries) {
      const ep = String(e.path || '');
      if (ep === p || ep.endsWith(p) || e.id === p) return { world: w, e };
    }
  }
  return null;
}

/** 文件名里不能有的字符换掉（路径是按名字拼的） */
function safeFile(n: string): string {
  return n.replace(/[\\/:*?"<>|\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名';
}

function newEntryId(): string {
  const rnd = (): string => Math.random().toString(36).slice(2, 8);
  return `e${Date.now().toString(36)}${rnd()}`;
}

/** 执行一个工具，返回给 AI 的字符串（出错也返回文字，别抛） */
/** 世界索引：每个世界有哪些条目（只有名字），给系统提示用。封顶 2400 字。 */
function worldIndexText(): string {
  const s = state;
  if (!s) return '';
  const lines: string[] = [];
  for (const w of s.worlds || []) {
    const es = w.entries || [];
    if (!es.length) continue;
    const head = '· ' + w.name + '（' + es.length + ' 条）：';
    const names = es.map((e) => e.name).join('、');
    const line = head + (names.length > 900 ? names.slice(0, 900) + '…' : names);
    lines.push(line);
    if (lines.join('\n').length > 2400) break;
  }
  return lines.join('\n');
}
/** 原始高程场：从电脑拉一次，存 IndexedDB（ArrayBuffer），之后离线可用 */
const FIELD_KEY = 'lk-map-field-v1';

function parseField(buf: ArrayBuffer): { w: number; h: number; scale: number; heights: Int16Array; prov: Uint8Array } | null {
  const u8 = new Uint8Array(buf);
  if (u8.length < 25) return null;
  const magic = new TextDecoder().decode(u8.subarray(0, 8));
  if (magic !== 'LKFIELD1') return null;
  const dv = new DataView(buf);
  const w = dv.getUint32(8, true);
  const h = dv.getUint32(12, true);
  const scale = dv.getFloat32(16, true);
  const n = w * h;
  if (u8.length < 20 + n * 2 + n) return null;
  return { w, h, scale, heights: new Int16Array(buf.slice(20, 20 + n * 2)), prov: new Uint8Array(buf.slice(20 + n * 2, 20 + n * 3)) };
}

async function loadField(): Promise<{ w: number; h: number; scale: number; heights: Int16Array; prov: Uint8Array } | null> {
  const hit = idb.get<ArrayBuffer>(FIELD_KEY);
  const cached = hit ? parseField(hit) : null;
  if (cached) return cached;
  try {
    const r = await api('/api/map-field');
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    const f = parseField(buf);
    if (!f) return null;
    void idb.put(FIELD_KEY, buf);
    return f;
  } catch (e) {
    return null;
  }
}

/** 沙箱：在 Blob Worker 里跑一段 JS —— 离线、无网络、无 DOM、4 秒超时。
 *  约定：代码把结果赋给 `out`；返回 {ok, out, logs} 或 {ok:false, error}。 */
function runJsSandbox(code: string, ms = 4000, field?: { w: number; h: number; scale: number; heights: Int16Array; prov: Uint8Array } | null): Promise<{ ok: boolean; out?: unknown; logs?: string[]; error?: string }> {
  return new Promise((resolve) => {
    let worker: Worker | null = null;
    let done = false;
    let url = '';
    const finish = (v: { ok: boolean; out?: unknown; logs?: string[]; error?: string }): void => {
      if (done) return;
      done = true;
      try { worker?.terminate(); } catch (e) { /* 已经死了 */ }
      if (url) URL.revokeObjectURL(url);
      resolve(v);
    };
    const timer = window.setTimeout(() => finish({ ok: false, error: '超时（4 秒）—— 别写死循环' }), ms);
    /* ⚠️ 别在 worker 顶层 `const fetch = …` —— fetch/console 已经是全局绑定，
       顶层再 const 一次是 **SyntaxError**（第三百九十轮踩过）。改成 new Function 传参。 */
    const src = [
      'self.onmessage = (ev) => {',
      '  const __field = (ev && ev.data && ev.data.field) || null;',
      '  const __logs = [];',
      '  const __str = (x) => { try { return typeof x === "string" ? x : JSON.stringify(x); } catch (e) { return String(x); } };',
      '  const __console = { log: (...a) => __logs.push(a.map(__str).join(" ")) };',
      '  const __ban = (what) => { throw new Error("沙箱里没有" + what); };',
      '  try {',
      '    const fn = new Function("console", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "self", "field",',
      '      __LK_CODE__ + "\\n;return typeof out === \\"undefined\\" ? null : out;");',
      '    const r = fn(__console, () => __ban("网络"), function () { __ban("网络"); }, function () { __ban("网络"); },',
      '      () => __ban("外部脚本"), {}, __field);',
      '    self.postMessage({ ok: true, out: (typeof r === "undefined" ? null : r), logs: __logs.slice(-20) });',
      '  } catch (e) {',
      '    self.postMessage({ ok: false, error: String(e && e.stack ? String(e.stack).split("\\n")[0] : e), logs: __logs.slice(-20) });',
      '  }',
      '};',
    ].join('\n').replace('__LK_CODE__', JSON.stringify(code));
    try {
      const blob = new Blob([src], { type: 'text/javascript' });
      url = URL.createObjectURL(blob);
      worker = new Worker(url);
    } catch (e) {
      window.clearTimeout(timer);
      finish({ ok: false, error: '这个环境不能起 Worker' });
      return;
    }
    worker.onmessage = (ev: MessageEvent) => { window.clearTimeout(timer); finish(ev.data as never); };
    worker.onerror = (ev: ErrorEvent) => { window.clearTimeout(timer); finish({ ok: false, error: String(ev.message || 'worker 出错') }); };
    worker.postMessage({ field: field || null });
  });
}

/** 去掉「循环内部提示」——那些是给模型看的括号话，不是正文。
 *  第三百九十七轮事故：模型把「这轮调用的工具已经够多了」这类话写进了 set_doc/append_doc，
 *  用户正文里就多了这么一句。凡是这类句子写库时一律剔除。
 *  返回 [清洗后的文本, 剔除的条数]。 */
const HINT_RE = /^[（(【]\s*(?:[^）)】]{0,40}(?:工具|轮次|不要再调用|系统提示|已经够多|资料已经够多|十分钟|直接基于|直接根据))[^）)】]{0,20}[）)】]?\s*$/;
function stripInternalHints(text: string): [string, number] {
  const lines = String(text || '').split('\n');
  let dropped = 0;
  const kept = lines.filter((ln) => {
    const t = ln.trim();
    if (!t) return true;
    if (t.startsWith('【工具 ') || t.startsWith('【tool ')) { dropped += 1; return false; }
    if (HINT_RE.test(t)) { dropped += 1; return false; }
    return true;
  });
  return [kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), dropped];
}

function runTool(name: string, args: Record<string, unknown>): string | Promise<string> {
  const all = allEntries();
  /** 读一条正文（read 单条和多条共用；分页 + 明说还剩多少） */
  const readOne = (p: string, offArg: unknown, limArg: unknown): string => {
    const hit = all.find((e) => (e.path || '') === p) || all.find((e) => (e.path || '').endsWith(p));
    if (!hit) {
      /* 给的是目录（或者写了半截路径）⇒ 直接把这一层列出来，省得它再猜 */
      const pref = p.replace(/\/+$/, '');
      const kids = all.filter((e) => String(e.path || '').startsWith(pref + '/'));
      if (kids.length) {
        return `「${pref}」是个目录，里面：\n` + kids.slice(0, 40).map((e) => e.path).join('\n') + '\n\n挑一条再 read。';
      }
      return `没找到「${p}」。先用 search 或 children 找准确路径。`;
    }
    /* ⚠️ 别静默截断 —— 原来硬切 6000 字，长文档（如 待办设定.md 8379 字）
       后半段 AI 根本没看到，却以为自己读完了。用户 2026-12-09 就是靠
       「读到一句没写完就断了」发现这个的。
       现在：给 offset/limit 分页，并在截断时**明说**还剩多少。 */
    const full = String(hit.text || '（空）');
    const off = Math.max(0, Number(offArg) || 0);
    const lim = Math.min(20000, Math.max(500, Number(limArg) || 12000));
    const part = full.slice(off, off + lim);
    const more = off + part.length < full.length
      ? `\n\n（还有 ${full.length - off - part.length} 字没读：再调 read，offset=${off + part.length}）`
      : '';
    const where = off > 0 ? `（从第 ${off} 字开始，共 ${full.length} 字）\n\n` : '';
    return `【${hit.name}】\n\n${where}${part}${more}`;
  };

  if (name === 'read') {
    const many = Array.isArray(args.paths) ? (args.paths as unknown[]).map((x) => String(x)).filter(Boolean) : [];
    if (many.length) {
      /* 一次读几条：每条给 5000 字、总量封顶 24000，够模型把一组相关设定一起看完 */
      const lim = Math.min(8000, Math.max(800, Number(args.limit) || 5000));
      const parts: string[] = [];
      let used = 0;
      for (const p of many.slice(0, 6)) {
        if (used >= 24000) { parts.push('（这次读得够多了，剩下的下次再读）'); break; }
        const txt = readOne(p, 0, lim);
        used += txt.length;
        parts.push(txt);
      }
      return parts.join('\n\n— — —\n\n');
    }
    return readOne(String(args.path || ''), args.offset, args.limit);
  }
  if (name === 'outline') {
    /* 一次看全貌：路径 + 摘要，封顶 9000 字（200 条左右），比 children 一层层翻快得多 */
    const p = String(args.path || '').replace(/\/+$/, '');
    const pref = p ? p + '/' : '';
    const list = all.filter((e) => !pref || String(e.path || '').startsWith(pref));
    if (!list.length) return '这个范围里没有条目。';
    let out = '';
    let skipped = 0;
    for (const e of list.slice().sort((a, b) => String(a.path || '').localeCompare(String(b.path || ''), 'zh'))) {
      const line = `${e.path || e.name}  —— ${summaryOf(e).slice(0, 60)}\n`;
      if (out.length + line.length > 9000) { skipped += 1; continue; }
      out += line;
    }
    return `${p || '全部世界'}：共 ${list.length} 条\n\n${out}`
      + (skipped ? `\n…还有 ${skipped} 条没列（用 children 缩小范围）` : '')
      + '\n\n（要正文：read(path)，或 read({paths:[…]}) 一次读几条）';
  }
  if (name === 'memo') {
    const kind = String(args.kind || '');
    const text = String(args.text || '').trim();
    const m = loadMemo();
    if (kind === 'thread') {
      if (!text) return 'text 是空的。';
      m.thread = text;
      saveMemo(m);
      return '正在讨论已更新。';
    }
    if (kind === 'memory') {
      if (!text) return 'text 是空的。';
      m.memory.push(text);
      saveMemo(m);
      return `记住了（记忆 ${m.memory.length} 条）。`;
    }
    if (kind === 'todo') {
      if (!text) return 'text 是空的。';
      m.todo.push({ id: 'td' + Date.now().toString(36), text, done: false });
      saveMemo(m);
      return `记下了（待讨论 ${m.todo.filter((t) => !t.done).length} 条）。`;
    }
    if (kind === 'todo_done') {
      const open = m.todo.filter((t) => !t.done);
      const idx = Number(args.index) || 0;
      const hit = idx > 0 ? open[idx - 1] : open.find((t) => t.text.includes(text) || text.includes(t.text));
      if (!hit) return '没找到那一条（给 index，或把原话贴一段）。';
      hit.done = true;
      saveMemo(m);
      return `勾掉了：${hit.text}`;
    }
    return 'kind 要选 thread / memory / todo / todo_done。';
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
    /* 命中处给一段上下文（第三百八十四轮）：只回一行摘要的话，模型常常还要再 read 一次；
       直接把关键词前后那一段贴出来，很多问题一轮就够了。 */
    const around = (e: Entry): string => {
      const t = String(e.text || '');
      const i = t.toLowerCase().indexOf(low);
      if (i < 0) return summaryOf(e);
      const s = Math.max(0, i - 120);
      return (s > 0 ? '…' : '') + t.slice(s, i + 200).replace(/\s+/g, ' ').trim() + '…';
    };
    return hits.map((e) => `- ${e.path || e.name}：${around(e)}`).join('\n');
  }
  if (name === 'children') {
    const p = String(args.path || '').replace(/\/+$/, '');
    const prefix = p ? p + '/' : '';
    /* ⚠️ 第三百四十轮修：以前只列**目录名**，AI 拿不到任何 `read(path)` 能用的路径，
       于是一直 children → children → 被"别再调工具"逼着交白卷（用户 2026-12-09 报的）。
       现在：子目录带 `/`，同层的**文件给完整路径 + 一行摘要**。 */
    const folders = new Map<string, number>();
    const files: Entry[] = [];
    for (const e of all) {
      const full = String(e.path || '') || String(e.name || '');
      if (prefix && !full.startsWith(prefix)) continue;
      const rest = prefix ? full.slice(prefix.length) : full;
      if (!rest) continue;
      if (rest.includes('/')) {
        const head = rest.split('/')[0];
        folders.set(head, (folders.get(head) || 0) + 1);
      } else {
        files.push(e);
      }
    }
    const lines: string[] = [];
    for (const [f, n] of [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'))) {
      lines.push(`${prefix}${f}/  （${n} 条）`);
    }
    for (const e of files.slice(0, 60)) {
      lines.push(`${e.path || e.name}  —— ${summaryOf(e).slice(0, 40)}`);
    }
    if (!lines.length) return '这个目录是空的。';
    const hint = files.length
      ? '（要看正文：read(上面那条完整路径)）'
      : '（这一层只有目录：继续 children(某个子目录) 往下看）';
    return lines.join('\n') + '\n\n' + hint;
  }

  /* ── 地图（第三百一十五轮只读，第三百一十九轮起可写标记）── */
  if (name === 'map_add_marker') {
    const label = String(args.label || '').trim();
    if (!label) return '标点什么？给我一个名字。';
    const wname = String(args.world || '').trim() || curWorldName();
    const world = ensureWorld(wname);
    let x = Number(args.x);
    let y = Number(args.y);
    /* 按区域名落点：AI 看不见底图，这是它最靠谱的方式（"标在利罗尔北边" → region + dy） */
    const regionName = String(args.region || '').trim();
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (!regionName) return '要么给 x/y（0~1），要么给 region（区域名）。';
      const m0 = (world.maps || [])[0];
      const rg = (m0?.regions || []).find((r) => r.name === regionName);
      if (!rg || rg.cx === undefined || rg.cy === undefined) {
        return `「${regionName}」这个区域没有中心点（可能还没画区域）。现有点：${(m0?.regions || []).map((r) => r.name).join('、') || '（没有区域）'}`;
      }
      x = rg.cx + (Number(args.dx) || 0);
      y = rg.cy + (Number(args.dy) || 0);
    }
    if (!world.maps || !world.maps.length) {
      world.maps = [{ id: `m${Date.now().toString(36)}`, name: '默认地图', width: 900, height: 500, markers: [], regions: [], paths: [] }];
    }
    const m = world.maps[0];
    const px = Math.round(Math.max(0, Math.min(1, x)) * (m.width || 900));
    const py = Math.round(Math.max(0, Math.min(1, y)) * (m.height || 500));
    m.markers = m.markers || [];
    m.markers.push({ label, x: px, y: py });
    afterWrite();
    paintMapMarks();
    return `已在「${m.name}」标了「${label}」（${x.toFixed(2)}, ${y.toFixed(2)}）。`;
  }

  if (name === 'map_draw_region' || name === 'map_draw_path') {
    const pts = Array.isArray(args.points) ? (args.points as unknown[]) : [];
    const cleaned: [number, number][] = [];
    for (const pt of pts) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      cleaned.push([Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]);
    }
    const min = name === 'map_draw_region' ? 3 : 2;
    if (cleaned.length < min) return `至少给 ${min} 个点（[[x,y],…]，0~1）。`;
    const wname = String(args.world || '').trim() || curWorldName();
    const world = ensureWorld(wname);
    if (!world.maps || !world.maps.length) {
      world.maps = [{ id: `m${Date.now().toString(36)}`, name: '默认地图', width: 900, height: 500, markers: [], regions: [], paths: [] }];
    }
    const m = world.maps[0];
    const W = m.width || 900;
    const H = m.height || 500;
    if (name === 'map_draw_region') {
      const rname = String(args.name || '').trim();
      if (!rname) return '区域得有个名字。';
      m.regions = m.regions || [];
      const old = m.regions.find((r) => r.name === rname);
      let sx = 0;
      let sy = 0;
      for (const p of cleaned) { sx += p[0]; sy += p[1]; }
      const rec = { name: rname, fill: String(args.fill || ''), cx: Math.round((sx / cleaned.length) * 1000) / 1000, cy: Math.round((sy / cleaned.length) * 1000) / 1000, points: cleaned };
      if (old) Object.assign(old, rec); else m.regions.push(rec);
      afterWrite();
      paintMapShapes();
      return `已圈出「${rname}」：${cleaned.length} 个点（中心 ${rec.cx}, ${rec.cy}）。`;
    }
    m.lines = m.lines || [];
    m.lines.push({ kind: String(args.kind || 'river'), points: cleaned.map((p): [number, number] => [Math.round(p[0] * W), Math.round(p[1] * H)]) });
    afterWrite();
    paintMapShapes();
    return `已画一条${String(args.kind || 'river')}线：${cleaned.length} 个点。`;
  }
  if (name === 'field_load') {
    return loadField().then((f) => {
    if (!f) return '拉不到原始场：电脑那边的灵框要开着，而且要先把 sim-field.bin 打好（tools/map-import/pack_field.py）。';
    let land = 0;
    let min = 32767;
    let max = -32768;
    for (let i = 0; i < f.heights.length; i += 1) {
      const v = f.heights[i];
      if (v > 0) land += 1;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return `原始场已在手机里：${f.w}×${f.h}，${f.heights.length} 个格点，陆地 ${(land * 100 / f.heights.length).toFixed(1)}%，`
      + `海拔 ${min}~${max} m。用 js 读 field.heights / field.prov 就能算（这一步不要重复调）。`;
    });
  }
  if (name === 'field_at') {
    const fx = Number(args.x);
    const fy = Number(args.y);
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) return 'x/y 要是 0~1 的数字。';
    return loadField().then((f) => {
      if (!f) return '还没有原始场：先 field_load()（要电脑那台灵框开着）。';
      const px = Math.max(0, Math.min(f.w - 1.001, fx * f.w - 0.5));
      const py = Math.max(0, Math.min(f.h - 1.001, fy * f.h - 0.5));
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const tx = px - x0;
      const ty = py - y0;
      const at = (xx: number, yy: number): number => f.heights[yy * f.w + xx];
      const v = at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty)
        + at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty;
      const prov = f.prov[y0 * f.w + x0];
      return `(${fx.toFixed(3)}, ${fy.toFixed(3)}) 海拔约 ${Math.round(v)} m，${v > 0 ? '陆地' : '海'}`
        + `${prov !== 255 ? `，省 ${prov}` : ''}（栅格 ${f.w}×${f.h}，±1 格内可能有几十公里误差）`;
    });
  }
  if (name === 'map_gen') {
    const wname = String(args.world || '').trim() || curWorldName();
    const world = ensureWorld(wname);
    const wantName = String(args.name || '').trim();
    const seed = Number(args.seed) || 7;
    const n = Math.min(3, Math.max(1, Number(args.continents) || 1));
    const islands = String(args.style || 'continent') === 'islands';
    /* 确定性 PRNG（mulberry32）：同一个 seed 一定给出同一片大陆 */
    const rnd = (() => {
      let t = seed >>> 0;
      return () => {
        t += 0x6D2B79F5;
        let x = t;
        x = Math.imul(x ^ (x >>> 15), x | 1);
        x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
      };
    })();
    const pick = (a: number, b: number): number => a + (b - a) * rnd();
    const r2 = (v: number): number => Math.round(v * 10000) / 10000;
    const blobs: { kind: string; points: [number, number][] }[] = [];
    for (let k = 0; k < n; k += 1) {
      const cx = n === 1 ? 0.5 : pick(0.28, 0.72);
      const cy = n === 1 ? 0.5 : pick(0.32, 0.68);
      const rad = n === 1 ? pick(0.30, 0.38) : pick(0.16, 0.24);
      const h1 = { a: pick(0.03, 0.09), f: pick(2, 4), p: pick(0, Math.PI * 2) };
      const h2 = { a: pick(0.015, 0.05), f: pick(5, 8), p: pick(0, Math.PI * 2) };
      const steps = 72;
      const pts: [number, number][] = [];
      for (let i = 0; i < steps; i += 1) {
        const a = (Math.PI * 2 * i) / steps;
        const rr = rad + h1.a * Math.sin(h1.f * a + h1.p) + h2.a * Math.cos(h2.f * a + h2.p);
        pts.push([r2(cx + rr * Math.cos(a) * 1.15), r2(cy + rr * Math.sin(a) * 0.85)]);
      }
      pts.push([pts[0][0], pts[0][1]]);
      blobs.push({ kind: 'coast', points: pts });
      if (islands) {
        const isl = 3 + Math.floor(rnd() * 4);
        for (let j = 0; j < isl; j += 1) {
          const ix = pick(0.12, 0.88);
          const iy = pick(0.12, 0.88);
          const ir = pick(0.015, 0.045);
          const ip: [number, number][] = [];
          for (let i = 0; i < 18; i += 1) {
            const a = (Math.PI * 2 * i) / 18;
            const rr = ir * (0.75 + 0.5 * rnd());
            ip.push([r2(ix + rr * Math.cos(a)), r2(iy + rr * Math.sin(a))]);
          }
          ip.push([ip[0][0], ip[0][1]]);
          blobs.push({ kind: 'island', points: ip });
        }
      }
    }
    const maps = world.maps || (world.maps = []);
    let m = wantName ? maps.find((x) => x.name === wantName) : maps[0];
    if (!m) {
      m = {
        id: 'map' + Date.now().toString(36),
        name: wantName || (islands ? '群岛' : '大陆图'),
        width: 900,
        height: 500,
        markers: [],
        regions: [],
        paths: [],
        lines: [],
      };
      maps.push(m);
    }
    m.lines = blobs;
    m.terrain = { style: islands ? 'islands' : 'island', form: 'ridge', seed };
    beforeWrite();
    afterWrite();
    return `已给「${wname} / ${m.name}」生成 ${blobs.length} 条轮廓（每条 ${blobs[0].points.length} 点左右），`
      + `地形 island · ridge · 种子 ${seed}。手机上打开地图就能看到。`;
  }
  if (name === 'map_export') {
    const asked = String(args.world || '').trim();
    const w = (state?.worlds || []).find((x) => x.name === (asked || curWorldName()))
      || (state?.worlds || []).find((x) => (x.maps || []).length);
    if (!w) return '手机这边还没有地图数据。';
    const maps = w.maps || [];
    const want = String(args.name || '').trim();
    const m = want ? maps.find((x) => x.name === want) : maps[0];
    if (!m) return `没有叫「${want}」的地图。现有：${maps.map((x) => x.name).join('、')}`;
    const lim = Math.min(400, Math.max(1, Number(args.limit) || 200));
    const parts = Array.isArray(args.parts) && args.parts.length
      ? (args.parts as unknown[]).map(String)
      : ['markers', 'regions', 'paths', 'lines'];
    const r2 = (n: number): number => Math.round(n * 100) / 100;
    const payload: Record<string, unknown> = { map: m.name, world: w.name, width: m.width, height: m.height };
    const truncated: string[] = [];
    if (parts.includes('markers')) {
      const all = m.markers || [];
      payload.markers = all.slice(0, lim).map((k) => ({ label: k.label, x: r2(k.x), y: r2(k.y) }));
      if (all.length > lim) truncated.push(`标记 ${all.length - lim} 条`);
    }
    if (parts.includes('regions')) {
      const all = m.regions || [];
      payload.regions = all.slice(0, lim).map((r) => ({
        name: r.name,
        cx: r.cx === undefined ? null : r2(r.cx), cy: r.cy === undefined ? null : r2(r.cy),
        points: Array.isArray(r.points) ? r.points.length : 0,
        bbox: Array.isArray(r.points) && r.points.length
          ? (() => {
            const xs = (r.points as number[][]).map((p) => p[0]);
            const ys = (r.points as number[][]).map((p) => p[1]);
            return [r2(Math.min(...xs)), r2(Math.min(...ys)), r2(Math.max(...xs)), r2(Math.max(...ys))];
          })()
          : null,
      }));
      if (all.length > lim) truncated.push(`区域 ${all.length - lim} 条`);
    }
    if (parts.includes('paths')) {
      const all = m.paths || [];
      payload.paths = all.slice(0, lim).map((r) => ({
        points: Array.isArray(r.points) ? r.points.length : Number(r.points) || 0,
        from: Array.isArray(r.points) && r.points.length ? (r.points[0] as number[]).map(r2) : null,
        to: Array.isArray(r.points) && r.points.length ? (r.points[r.points.length - 1] as number[]).map(r2) : null,
      }));
      if (all.length > lim) truncated.push(`路径 ${all.length - lim} 条`);
    }
    if (parts.includes('lines')) {
      const all = m.lines || [];
      payload.lines = all.slice(0, lim).map((ln) => ({
        kind: ln.kind || 'line',
        points: Array.isArray(ln.points) ? ln.points.length : 0,
        sample: Array.isArray(ln.points) ? ln.points.slice(0, 60).map((q) => [r2(q[0]), r2(q[1])]) : [],
      }));
      if (all.length > lim) truncated.push(`矢量线 ${all.length - lim} 条`);
    }
    if (m.terrain) payload.terrain = m.terrain;
    /* 单位说明：标记是像素；区域/矢量线是**归一化 0~1**（桌面端为了省体积抽稀过）。
       混着用会算错，所以直接写在数据里（第三百九十一轮）。 */
    payload.units = {
      markers: 'pixel（0..width / 0..height）',
      regions: 'normalized 0..1（乘以 width/height 得到像素）',
      lines: 'normalized 0..1（sample 只是前 60 个点）',
    };
    if (truncated.length) payload.truncated = truncated.join('、') + '（调大 limit 或分 parts 取）';
    return JSON.stringify(payload);
  }
  if (name === 'js') {
    const code = String(args.code || '');
    if (!code.trim()) return 'code 是空的。';
    return loadField().then((f) => runJsSandbox(code, 4000, f)).then((r) => {
      if (!r.ok) {
        return `跑失败了：${r.error || '未知错误'}${r.logs && r.logs.length ? `\n日志：\n${r.logs.join('\n')}` : ''}`;
      }
      let txt = '';
      try { txt = JSON.stringify(r.out); } catch (e) { txt = String(r.out); }
      if (txt === undefined) txt = 'null';
      const logs = r.logs && r.logs.length ? `\n日志：\n${r.logs.join('\n')}` : '';
      return `结果：${txt.slice(0, 4000)}${logs.slice(0, 800)}`;
    });
  }
  if (name === 'list_maps') {
    const want = String(args.world || '').trim();
    const rows: string[] = [];
    for (const w of state?.worlds || []) {
      if (want && w.name !== want) continue;
      for (const m of w.maps || []) {
        rows.push(`- ${w.name} / ${m.name}（${m.width}×${m.height}）：标记 ${m.markers.length} · 区域 ${m.regions.length} · 路径 ${m.paths.length}`);
      }
    }
    return rows.length ? rows.join('\n') : '手机这边还没有地图数据（电脑上生成一张地图后重新连一下）。';
  }
  if (name === 'read_map') {
    const asked = String(args.world || '').trim();
    const wantWorld = asked || curWorldName();
    const w = (state?.worlds || []).find((x) => x.name === wantWorld)
      /* 没指定世界、当前世界又没图 ⇒ 退到"第一个有图的"，方便它先摸一遍 */
      || (!asked ? (state?.worlds || []).find((x) => (x.maps || []).length) : undefined);
    if (!w) return asked ? `没有「${asked}」这个世界。` : '手机这边还没有地图数据。';
    const maps = w.maps || [];
    if (!maps.length) return `「${w.name}」还没有地图。`;
    const want = String(args.name || '').trim();
    const m = want ? maps.find((x) => x.name === want) : maps[0];
    if (!m) return `没有叫「${want}」的地图。现有：${maps.map((x) => x.name).join('、')}`;
    const out: string[] = [`地图「${m.name}」 ${m.width}×${m.height}（${w.name}）`];
    if (m.terrain) {
      out.push(`地形：${[m.terrain.style, m.terrain.form, m.terrain.seed !== undefined ? '种子 ' + m.terrain.seed : ''].filter(Boolean).join(' · ') || '（没参数）'}`);
    }
    out.push(m.markers.length
      ? `标记（${m.markers.length}）：` + m.markers.slice(0, 24).map((k) => `${k.label}(${Math.round(k.x)},${Math.round(k.y)})`).join('、')
      : '标记：没有');
    out.push(m.regions.length
      ? `区域（${m.regions.length}）：` + m.regions.slice(0, 24).map((r) => `${r.name}${r.cx !== undefined ? `(${r.cx},${r.cy})` : ''}`).join('、')
      : '区域：没有');
    out.push(m.lines && m.lines.length
      ? `矢量线（${m.lines.length}）：` + m.lines.slice(0, 6).map((ln) => `${ln.kind || 'line'}(${(ln.points || []).length} 点)`).join('、')
      : '矢量线：没有（所以底图上看不到大陆轮廓）');
    if (m.terrain) out.push(`地形：${m.terrain.style || ''} ${m.terrain.form || ''} 种子 ${m.terrain.seed ?? '-'}`);
    out.push(m.paths.length ? `路径（${m.paths.length}）：` + m.paths.slice(0, 12).map((x) => `轨迹(${x.points} 点)`).join('、') : '路径：没有');
    return out.join('\n');
  }

  /* ── 写工具（第三百一十轮）── */
  if (name === 'create_entity' || name === 'set_doc' || name === 'append_doc' || name === 'edit_doc'
    || name === 'rename_entry' || name === 'delete_entry' || name === 'create_node' || name === 'set_year') {
    beforeWrite();            /* 撤销用的快照：改之前拍 */
  }
  if (name === 'create_entity') {
    const nm = String(args.name || '').trim();
    if (!nm) return '名字是空的。';
    const wname = String(args.world || '').trim() || curWorldName();
    const type = String(args.type || '').trim() || curType();
    const world = ensureWorld(wname);
    const dup = world.entries.find((e) => e.name === nm && e.type === type);
    if (dup) return `「${nm}」已经有了（路径 ${dup.path || '无'}），要改就用 set_doc / append_doc。`;
    const e: Entry = {
      id: newEntryId(),
      name: nm,
      kind: 'entity',
      type,
      text: String(args.text || ''),
      path: `${wname}/_设定/${type}/${safeFile(nm)}.md`,
    };
    world.entries.push(e);
    afterWrite();
    return `已新建「${nm}」（${type}）\n路径：${e.path}`;
  }
  if (name === 'set_doc') {
    const p = String(args.path || '');
    const ref = findEntryRef(p);
    if (!ref) return `没找到「${p}」。先用 search 或 children 找准确路径。`;
    const [clean, dropped] = stripInternalHints(String(args.text || ''));
    if (!clean) return '正文是空的（或只剩系统提示），没改。';
    ref.e.text = clean;
    afterWrite();
    return `已整篇替换「${ref.e.name}」（${ref.e.text.length} 字${dropped ? `，剔掉 ${dropped} 句系统提示` : ''}）。现在开头是：${ref.e.text.slice(0, 40)}`;
  }
  if (name === 'append_doc') {
    const p = String(args.path || '');
    const ref = findEntryRef(p);
    if (!ref) return `没找到「${p}」。先用 search 或 children 找准确路径。`;
    const [add, dropped] = stripInternalHints(String(args.text || '').trim());
    if (!add) return '要追加的内容是空的（或只剩系统提示），没写。';
    ref.e.text = (String(ref.e.text || '').trim() + '\n\n' + add).trim();
    afterWrite();
    return `已在「${ref.e.name}」末尾追加 ${add.length} 字${dropped ? `（剔掉 ${dropped} 句系统提示）` : ''}。现在末尾是：${ref.e.text.slice(-40)}`;
  }
  if (name === 'edit_doc') {
    /* 改一小段：比 set_doc 安全得多（整篇重写一旦截断/串行，正文就废了） */
    const p = String(args.path || '');
    const ref = findEntryRef(p);
    if (!ref) return `没找到「${p}」。先用 search 或 children 找准确路径。`;
    const oldText = String(args.old ?? '');
    const newText = String(args.new ?? '');
    if (!oldText) return 'old 是空的：要替换的原文片段没给。';
    const body = String(ref.e.text || '');
    const count = body.split(oldText).length - 1;
    if (!count) {
      return `正文里没找到这段原文。${ref.e.name} 现在开头是：「${body.slice(0, 80)}」`
        + '—— 请把要改的那一段**原样**复制（连标点和换行一起）。';
    }
    if (count > 1) return `这段原文在正文里出现 ${count} 次，改不准。多带几句上下文（前后各一句）再试。`;
    ref.e.text = body.replace(oldText, newText);
    afterWrite();
    const at = ref.e.text.indexOf(newText);
    const around = at >= 0
      ? ref.e.text.slice(Math.max(0, at - 20), at + newText.length + 20)
      : ref.e.text.slice(0, 60);
    return `已改「${ref.e.name}」1 处（${oldText.length} 字 → ${newText.length} 字）。现在那一带是：…${around}…`;
  }
  if (name === 'rename_entry') {
    const p = String(args.path || '');
    const nm = String(args.name || '').trim();
    if (!nm) return '新名字是空的。';
    const ref = findEntryRef(p);
    if (!ref) return `没找到「${p}」。`;
    ref.e.name = nm;
    if (ref.e.path) {
      const parts = ref.e.path.split('/');
      parts[parts.length - 1] = `${safeFile(nm)}.md`;
      ref.e.path = parts.join('/');
    }
    afterWrite();
    return `已改名成「${nm}」。`;
  }
  if (name === 'delete_entry') {
    const p = String(args.path || '');
    const ref = findEntryRef(p);
    if (!ref) return `没找到「${p}」。`;
    const nm = ref.e.name;
    ref.world.entries = ref.world.entries.filter((x) => x !== ref.e);
    afterWrite();
    return `已删掉「${nm}」。`;
  }
  if (name === 'create_node') {
    const title = String(args.title || '').trim();
    if (!title) return '标题是空的。';
    const year = Number(args.year);
    if (!Number.isFinite(year)) return '年份要给数字。';
    const wname = String(args.world || '').trim() || curWorldName();
    const world = ensureWorld(wname);
    /* 默认落到这个世界现有的一条时间线上（事件挂在 `<世界>/<时间线>/<标题>.md`） */
    const tl = String(args.timeline || '').trim()
      || world.entries.find((x) => x.kind === 'node' && x.timeline)?.timeline
      || '主线';
    const e: Entry = {
      id: newEntryId(),
      name: title,
      kind: 'node',
      timeline: tl,
      year,
      text: String(args.text || ''),
      path: `${wname}/${tl}/${safeFile(title)}.md`,
    };
    world.entries.push(e);
    afterWrite();
    return `已新建事件「${title}」（${tl} · ${year} 年）\n路径：${e.path}`;
  }
  if (name === 'set_year') {
    const p = String(args.path || '');
    const y = Number(args.year);
    if (!Number.isFinite(y)) return '年份要给数字。';
    const ref = findEntryRef(p);
    if (!ref) return `没找到「${p}」。`;
    if (ref.e.kind !== 'node') return `「${ref.e.name}」不是事件节点。`;
    ref.e.year = y;
    afterWrite();
    return `「${ref.e.name}」改到 ${y} 年。`;
  }
  return `没有叫 ${name} 的工具。`;
}

/**
 * 带工具的对话循环。最多 MAX_ROUND 轮，防止 AI 一直要工具要不停。
 * 注意：工具调用那几轮**不流式渲染**（边流边解析 tool_calls 太容易出错），
 *      最后一轮纯文本时才走流式。
 */
/* 工具循环：**不设轮数上限**（第三百九十七轮，用户要求「别限制调用次数」）。
 * 但完全不设闸会卡死，所以留三道闸：
 *   · 连续两次「同一个工具 + 同样参数」= 死循环，立刻停
 *   · 工具结果累计超过 TOOL_CHAR_BUDGET 字 = 上下文要爆了，停
 *   · 整轮超过 TOOL_DEADLINE_MS（10 分钟）= 停（防模型无意义地刷小工具）
 * 用户要的是「想翻二十层就翻二十层」，这三道闸只在真失控时触发。 */
const TOOL_CHAR_BUDGET = 90000;   /* 第三百八十四轮：世界大，一次多给点（deepseek-chat 上下文够） */
const TOOL_DEADLINE_MS = 10 * 60 * 1000;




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
/** 从「一段可能含 JSON 的文本」里读出 {name, arguments}；读不出返回 null */
function readCallJson(raw: string): { name: string; args: Record<string, unknown> } | null {
  const s = raw.trim();
  const at = s.indexOf('{');
  if (at < 0) return null;
  const end = matchBrace(s, at);
  if (end <= at) return null;
  try {
    const j = JSON.parse(s.slice(at, end + 1)) as Record<string, unknown>;
    const fn = (j.function || j) as Record<string, unknown>;
    const name = String(fn.name || fn.tool || j.name || '').trim();
    if (!/^[A-Za-z_][\w-]*$/.test(name)) return null;
    let args: unknown = fn.arguments ?? fn.parameters ?? fn.args ?? j.arguments ?? {};
    if (typeof args === 'string') { try { args = JSON.parse(args as string); } catch (e) { args = {}; } }
    return { name, args: (args && typeof args === 'object' ? args : {}) as Record<string, unknown> };
  } catch (e) {
    return null;
  }
}

/** 从 text[start] 的 '{' 开始找配对的 '}'（跳过字符串里的括号）；找不到返回 -1 */
function matchBrace(text: string, start: number): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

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

  /* 格式三：JSON 塞在 <tool-call> / <tool_call> 里（deepseek 常这样） */
  const jsonXmlRe = /<tool[_-]calls?>\s*([\s\S]*?)<\/tool[_-]calls?>/gi;
  while ((x = jsonXmlRe.exec(text))) {
    const got = readCallJson(x[1]);
    if (got) out.push(got);
  }
  if (out.length) return out;

  /* 格式四：```json … ``` 代码块里有 name / arguments */
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  while ((x = fenceRe.exec(text))) {
    const got = readCallJson(x[1]);
    if (got) out.push(got);
  }
  if (out.length) return out;

  /* 格式五：裸 JSON —— 模型直接吐 {"name":"set_doc","arguments":{…}} */
  let idx = 0;
  for (;;) {
    const at = text.indexOf('"name"', idx);
    if (at < 0) break;
    const start = text.lastIndexOf('{', at);
    if (start >= 0) {
      const end = matchBrace(text, start);
      if (end > start) {
        const got = readCallJson(text.slice(start, end + 1));
        if (got) out.push(got);
        idx = end + 1;
        continue;
      }
    }
    idx = at + 6;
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

/** 当前哪些思考条是展开的（key = 思考内容前 40 字）。
 *  流式时 paintText 每帧都重建 innerHTML，不记住状态的话一展开就被关回去。 */
const openThinks = new Set<string>();

function thinkKey(r: string): string {
  return String(r || '').trim().slice(0, 40);
}

/** 思考折叠条（自绘，能动画）。`live` = 正在流式输出，标题显示"思考中"。 */
function thinkHtml(r: string, live = false): string {
  if (!r.trim()) return '';
  const key = thinkKey(r);
  const open = openThinks.has(key);
  const head = r.split('\n').find((x) => x.trim()) || '…';
  return `<div class="think${open ? ' is-open' : ''}" data-think="${escapeHtml(key)}">`
    + `<button class="think__sum" data-think-toggle="${escapeHtml(key)}">`
    + `<span class="think__caret">▸</span>`
    + `<span class="think__txt">${live ? '思考中' : '思考'} · ${escapeHtml(head).slice(0, 40)}</span>`
    + `</button>`
    + `<div class="think__body"><div class="think__inner"><div>${escapeHtml(r)}</div></div></div>`
    + `</div>`;
}

/** 把思考内容从正文里剥掉。
 *
 *  为什么要单独写一个：模型有时把 reasoning 也塞进 content（或者我们某次兜底
 *  把 think 拼进了正文），于是界面上「思考」折叠条下面又重复一遍。
 *  原来只比对"思考开头 30 字"，措辞稍有差别就剥不掉 —— 用户 2026-12-09
 *  在「重新生成」时又碰上了一次。这里改成忽略空白 + 全量剥离。 */
function stripReasoningFromContent(content: string, reasoning?: string): string {
  let txt = String(content || '');
  const th = String(reasoning || '').trim();
  if (!th || !txt.trim()) return txt;

  /* 忽略空白后比对：模型经常在正文里把换行/空格改掉 */
  const norm = (x: string): string => x.replace(/\s+/g, '');
  const nTh = norm(th);
  if (nTh.length < 20) return txt;

  /* 逐个候选头：先长后短，避免切太碎 */
  const heads = [40, 30, 24].map((n) => nTh.slice(0, n)).filter((h) => h.length >= 20);
  for (let round = 0; round < 3; round++) {
    let cut = false;
    for (const head of heads) {
      /* 在正文里按"忽略空白"的方式找这个头 */
      const flat = norm(txt);
      const at = flat.indexOf(head);
      if (at < 0) continue;
      /* 把 flat 的下标映射回原串下标 */
      let cnt = 0;
      let start = -1;
      let end = -1;
      for (let i = 0; i < txt.length; i++) {
        if (!/\s/.test(txt[i])) {
          if (cnt === at && start < 0) start = i;
          cnt++;
          if (cnt === at + nTh.length) { end = i + 1; break; }
        }
      }
      if (start < 0 || end <= start) continue;
      /* 切掉 [start, end)，但如果切完只剩空白，就别切（那是唯一内容） */
      const before = txt.slice(0, start);
      const after = txt.slice(Math.min(txt.length, end));
      const merged = (before + after).trim();
      if (!merged) continue;
      txt = merged;
      cut = true;
      break;
    }
    if (!cut) break;
  }
  return txt;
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

async function sayDirect(
  raw: string,
  ctx: string,
  ai: HTMLElement | null,
  images: string[] = [],
  /** 重新生成时：把回答写进这个节点，而不是新建一条 */
  writeTo?: string,
): Promise<void> {
  const cfg = loadCfg();
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) {
    ai?.remove();
    pushMsg('is-err', '没配 AI：点右上角齿轮填 API Key');
    return;
  }
  const cur = curDoc as Entry | null;
  /* 正文**不再**每次塞进来 —— 只告诉 AI「用户在看哪一条」，它想读哪个自己调。
     ⚠️ 别再改回塞正文（用户明确要求）。 */
  const watching = cur ? `${cur.name}（路径 ${cur.path || '无'}）` : '没打开任何条目';
  let sys = '你是灵框的助手，帮创作者想世界观、解释设定、找前后矛盾。回答用中文。坦诚、直给，该反对就反对，别客套、别堆免责声明。'
    + '\n\n读：children(path) 列目录（列出来的文件带**完整路径**）、read(path) 读一条正文、search(q) 搜关键词。'
    + '要摸清一个世界：先 children(「世界名」) 看有哪几层，再 children(「世界名/_设定/类型」) 或 search 拿路径，最后 read 那几条。'
    + '需要具体内容就调，别猜、别编。'
    + '手机屏幕窄：表格最多 3 列，超了改成要点列表；表里每格尽量不超过 12 个字。'
    + '\n算东西别在脑子里硬算：map_export(地图名) 先把地图原始坐标导成 JSON，再用 js(code) 在本地跑一段 JS（离线、4 秒、没有网络，结果赋给 out）。拟合投影、算距离/面积/统计都走这条路。'
    + '\n要看原始地形：field_load() 把电脑那张图的**高程场**（512×256 int16 米 + 省 id）拉到手机缓存，之后 js 里直接读 field.heights / field.prov 算海拔分布、坡度、陆地占比、流域之类 —— 比矢量轮廓准。'
    + '\n要判断**具体某个点**（港口、山口、渡口）是海是陆、海拔多少：field_at({x,y})，x/y 用地图归一化坐标（跟 map_export 的坐标同一套）。放港口先查海岸线附近几个点，别凭印象。'
    + '\n改：edit_doc（改一小段：给 old 原文 + new 替换，**改一段优先用它**）、append_doc（末尾追加）、set_doc（整篇替换，只在几乎全改时用）、create_entity（新建设定）、rename_entry（改名）、'
    + 'delete_entry（删除）、create_node（新建事件，带 year）、set_year（改事件年份）。'
    + '要动手就直接动手，不用先问；改完界面会立刻变。'
    + '\n⚠️ 这些改动**落在手机上这一份**（手机自己保存，不影响电脑那份）。'
    + '\n\n用户当前在看：' + watching
    + '（**别在回答里复述这句**）。';

  const sid = ensureMsSession();
  /* 压缩过的摘要接在系统提示后面（更早的原话已经不在历史里了） */
  const sum = msSumOf(sid);
  if (sum) sys += '\n\n【前面聊过的摘要（更早的原话已经压成这一段）】\n' + sum;
  /* 世界索引（第三百八十四轮）：只有名字、没有正文，封顶 2400 字。
     有了它，模型不用先 children→children 摸一圈才知道有哪些东西。 */
  const idx = worldIndexText();
  if (idx) sys += '\n\n【这个世界有哪些条目（只有名字；正文要 read）】\n' + idx;
  /* 跨轮记忆：不进消息历史，压缩碰不到 */
  sys += memoText();
  const past = (msHist()[sid] || []).slice(0, -1);
  const el = ai || pushMsg('is-ai', '');
  markStreaming(el);
  let think = '';
  let acc = '';

  /* 流式时"贴着底部"是想要的，但**用户往上翻的时候不能把他拽回来**：
     盯着 #msgs 的滚动，离底超过 60px 就当他往上翻了，停止自动跟。
     （第三百六十六轮：原来每帧无条件 box.scrollTop = scrollHeight，翻不上去。） */
  const scrollBox = document.getElementById('msgs');
  let stick = true;
  const onScroll = (): void => {
    if (!scrollBox) return;
    stick = scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 60;
  };
  scrollBox?.addEventListener('scroll', onScroll, { passive: true });

  /* ────────────────────────────────────────────────────────────
     为什么**不用流式**：
     这个端点（deepseek-flash）在流式 + tools 时会把工具调用写成 DSML / <tool-call> 文本，
     流式过程中会一点点漏进正文，边流边解析又极容易错。
     改成：**全用非流式**跑工具循环 → 拿到最终答案 → 再逐字打出来。
     打字感靠 typewriter，不靠 SSE。
     ──────────────────────────────────────────────────────────── */

  const base = cfg.baseUrl.replace(/\/+$/, '');
  const msgs: Record<string, unknown>[] = [
    { role: 'system', content: sys },
    ...past.filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content })),
    /* 有图且模型能读图 ⇒ 走 multimodal；否则只发文字并说明一句 */
    ...(() => {
      const text = ctx ? `${ctx}\n${raw}` : raw;
      if (images.length && modelSeesImages(cfg)) {
        return [{ role: 'user', content: [
          { type: 'text', text },
          ...images.map((u) => ({ type: 'image_url', image_url: { url: u } })),
        ] }];
      }
      if (images.length) return [{ role: 'user', content: text + `\n\n（附了 ${images.length} 张图，但当前模型看不了图；换成支持视觉的模型再试）` }];
      return [{ role: 'user', content: text }];
    })(),
  ];

  const usedTools: string[] = [];
  /* 已经因为「工具调用写成文本」纠过一次（只纠一次，别无限循环） */
  let retriedCallFormat = false;
  /* 等待要看得见：显示"在做什么 + 已经多少秒"。卡住时截一张图就能判断卡在哪一步。 */
  const t0 = Date.now();
  let phase = '请求中';
  let typing = false;
  const ticker = window.setInterval(() => {
    if (!el || typing) return;
    el.innerHTML = '<span class="tool-calling">' + phase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's</span>';
  }, 1000);
  let lastCallSig = '';      /* 上一轮要调的工具签名（死循环检测用） */
  let toolChars = 0;         /* 工具结果累计字数（预算闸） */
  /** 一次非流式请求（带自动重试）。
   *
   *  ⚠️ 为什么要重试：手机切到别的 app 再回来，WiFi 常常已经休眠过一轮，
   *  那个 fetch 会直接 reject（TypeError: Failed to fetch），用户看到的就是
   *  「直连失败」。这种情况重试一两秒通常就通了 —— 不该让人手动再问一遍。
   *  只对**网络类**错误重试；HTTP 4xx/5xx 是服务端明确表态，重试没意义。 */
  const once = async (withTools: boolean) => {
    const res = await providerFetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: msgs,
        /* 思考只给推理模型开：每一轮都 reasoning_effort high 会把"查两条设定再回答"
           串成几十秒（手机端还是非流式，一轮一个完整请求）。 */
        ...(wantsThinking(cfg.model) ? { thinking: { type: 'enabled' }, reasoning_effort: 'high' } : {}),
        ...(withTools ? { tools: AI_TOOLS } : {}),
        stream: false,
      }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${t ? '：' + t.slice(0, 200) : ''}`);
    }
    const j = (await res.json()) as {
      choices?: {
        message?: {
          content?: string;
          reasoning_content?: string;
          tool_calls?: { id: string; function: { name: string; arguments: string } }[];
        };
      }[];
    };
    const m = j.choices?.[0]?.message || {};
    const text = String(m.content || '');
    /* 原生 tool_calls 优先；没有就试着从文本里抠（DSML / <tool-call> 两种） */
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      for (const tc of m.tool_calls) {
        let a: Record<string, unknown> = {};
        try { a = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>; } catch (e) { /* 无效 JSON */ }
        calls.push({ name: tc.function.name, args: a });
      }
    } else {
      calls.push(...parseDsml(text));
    }
    return { text, think: String(m.reasoning_content || ''), calls };
  };

  const call = async (withTools: boolean) => {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await once(withTools);
      } catch (e) {
        lastErr = e;
        const msg = e instanceof Error ? e.message : String(e);
        const isHttp = /HTTP \d{3}/.test(msg);      /* 服务端有回应 ⇒ 别重试 */
        if (isHttp) throw e;
        if (attempt < 2) {
          if (el) el.innerHTML = '<span class="tool-calling">网络抖了一下，重试中…</span>';
          await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        }
      }
    }
    throw lastErr;
  };

  const paintText = (): void => {
    if (!el) return;
    el.classList.add('doc');
    const thHtml = thinkHtml(think, !acc);
    el.innerHTML = thHtml + renderAi(acc || '…');
    bindAiLinks(el);
    if (stick && scrollBox) scrollBox.scrollTop = scrollBox.scrollHeight;
  };

  try {
    /* ── 工具循环（非流式，最多 MAX_ROUND 轮）── */
    const loopStart = Date.now();
  for (let round = 0; ; round += 1) {
      phase = round === 0 ? '等模型回答' : '第 ' + (round + 1) + ' 轮';
      if (el) el.innerHTML = '<span class="tool-calling">' + phase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's</span>';
      let r: { text: string; think: string; calls: { name: string; args: Record<string, unknown> }[] };
      try {
        r = await call(true);
      } catch (e) {
        console.warn('[ai] 带工具的请求失败：', e);
        /* 带 tools 报错 ⇒ 这个模型不认，记下来，退回纯问答 */
        if (String(e).includes('HTTP 4')) {
          try { localStorage.setItem('lk-ai-notools-' + String(cfg.model || ''), '1'); } catch (e2) { /* 无痕 */ }
        }
        r = await call(false);
      }
      if (r.think) think = r.think;
      if (!r.calls.length) {
        /* ⚠️ 第三百八十七轮：模型有时把工具调用写成文本（DSML / <tool-call> / 裸 JSON）。
           解析不出来就被当成「最终回答」，再被 stripToolNoise 剥干净 —— 用户看到「已写入」，
           库里一个字没动（用户 2026-12-10 就是这么被坑的）。
           所以：文本里带着工具痕迹却没解析出调用 ⇒ 这一轮不算答案，纠它一次。 */
        const stripped = stripToolNoise(r.text) !== r.text;
        const looksLikeCall = stripped
          || /"(arguments|parameters)"\s*:/.test(r.text)
          || /<tool[_-]?call/i.test(r.text);
        if (looksLikeCall && !retriedCallFormat) {
          retriedCallFormat = true;
          msgs.push({ role: 'assistant', content: r.text });
          msgs.push({
            role: 'user',
            content: '（系统提示：你上一句把工具调用写成了文本，并没有真正执行，数据没有变。'
              + '请改用 functions/tools 的方式重新发起调用；不需要工具就直接回答，别写调用格式。）',
          });
          continue;
        }
        acc = r.text;
        break;
      }
      /* ⚠️ 轮次用完、但模型**还在要工具**时，它那一轮的文本不能当答案 ——
         那多半是过程语（"我现在直接打开几条核心设定""让我先查一下"），
         把它当答案的后果就是：用户看到 AI 说要干件事，然后对话就断了。
         所以这里**故意不存文本**，留给下面「逼它回答」那条路。 */
      /* 时间闸：整轮跑太久就收（不限轮数之后，这是唯一防失控的硬边界） */
      if (Date.now() - loopStart > TOOL_DEADLINE_MS) {
        msgs.push({ role: 'user', content: '（已经查了十分钟，别再调工具了：直接用上面拿到的内容回答。）' });
        break;
      }

      /* ★ 死循环检测：这次要调的东西，跟上一轮**一模一样** ⇒ 它原地打转了，停。
         （比对「工具名 + 参数 JSON」的拼接，顺序无关的差别不管 —— 够用了） */
      const sig = r.calls.map((c) => c.name + ':' + JSON.stringify(c.args)).sort().join('|');
      if (sig === lastCallSig) {
        acc = acc || '（这个工具我已经查过了，结果在上面 —— 直接回答吧。）';
        break;
      }
      lastCallSig = sig;

      /* 要工具：报个状态，跑掉，把结果塞回对话 */
      if (el) {
        el.innerHTML = `<span class="tool-calling">调用 ${[...new Set(r.calls.map((c) => c.name))].join('、')}…</span>`;
      }
      msgs.push({ role: 'assistant', content: r.text || '', ...(r.think ? { reasoning_content: r.think } : {}) });
      const outs: string[] = [];
      for (const c of r.calls) {
        usedTools.push(c.name);
        const out0 = runTool(c.name, c.args);
        const out = typeof out0 === 'string' ? out0 : await out0;
        toolChars += out.length;
        outs.push(`【工具 ${c.name} 的结果】\n${out}`);
      }
      msgs.push({ role: 'user', content: outs.join('\n\n') });
      if (toolChars > TOOL_CHAR_BUDGET) {
        acc = acc || '（这一轮查的资料已经够多了，直接基于上面的内容回答。）';
        break;
      }
    }
    if (!acc.trim()) {
      /* 模型一直要工具、不肯直接答 —— 那就**不给工具**再问一次，逼它出正文。 */
      msgs.push({
        role: 'user',
        content: '（工具轮次用完了，不要再调用工具：直接根据**上面已经拿到的内容**回答。'
          + '如果确实没读到需要的东西，就照实说"我没读到 X"，并说清还需要读哪个路径 —— 不要编。）',
      });
      let err = '';
      try {
        const fin = await call(false);
        if (fin.think) think = fin.think;
        acc = stripToolNoise(fin.text);
      } catch (e) {
        err = e instanceof Error ? e.message : String(e);
      }
      if (!acc.trim()) {
        acc = err
          ? `请求失败：${err}`
          : '（模型调了工具但没写正文。把问题再说具体一点，或者换个模型试试。）';
      }
    }
    acc = stripToolNoise(acc);

    /* ── 逐字打出来（有打字感，不靠 SSE）── */
    typing = true;
    const full = acc;
    acc = '';
    const step = Math.max(1, Math.ceil(full.length / 120));
    for (let i = 0; i < full.length; i += step) {
      acc = full.slice(0, i + step);
      paintText();
      await new Promise((r) => setTimeout(r, 16));
      if (i > 800) { acc = full; break; }   /* 太长的直接出，别让人等 */
    }
    acc = full;
    paintText();

    /* 工具调用那一行小字：**挂在回答节点上**，不单独占一个节点。
       （单独占节点会把树搞成 user → 工具 → 回答，导致小字跟消息脱节、
       重新生成多一条、而且新回答跟旧回答不再是兄弟 ⇒ 没有 <m/n>。） */
    const toolNote = usedTools.length
      ? `调用了 ${[...new Set(usedTools)].join('、')} 共 ${usedTools.length} 次`
      : '';
    /* 存之前也去一次重（理由同上），免得下次重进把思考贴两遍 */
    const accStore = stripReasoningFromContent(acc, think);
    let nid: string | null = writeTo || null;
    if (writeTo) msSetNodeContent(sid, writeTo, accStore, think || undefined, toolNote);
    else nid = msHistPush(sid, 'assistant', accStore, think || undefined, toolNote);
    /* 视角落到这条回答的第一行（长回答不用再手动往回滚）。
       用户刚才自己往上翻了就别动他 —— 那时候"停在他看的地方"才是对的。 */
    settleNid = stick ? nid : null;
    /* 重画一次：新气泡是 pushMsg 建的，没经过 renderMsgs，
       所以底部那排图标（复制/重新生成/删除）不会自动挂上 —— 这里补。
       ⚠️ 用户刚才往上翻了（stick=false）就传 keepScroll，保住他那一眼 ——
       否则这次重画会把他拽回底部（第三百六十六轮实测就是这样白做的）。 */
    renderMsgs(!stick);
  } catch (e) {
    ai?.remove();
    pushErrRetry('直连失败：' + (e instanceof Error ? e.message : String(e)));
  } finally {
    window.clearInterval(ticker);
    scrollBox?.removeEventListener('scroll', onScroll);
  }
}

/** 出错的提示 + 「重试」：失败时别把那条提问作废（切后台断网、超时都会走到这儿）。
 *  重试 = 用同一个问题再跑一遍，不重复记消息。 */
function pushErrRetry(text: string): void {
  const box = document.getElementById('msgs');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'msg is-err';
  el.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;';
  el.textContent = text;
  const b = document.createElement('button');
  b.className = 'plain';
  b.textContent = '重试';
  b.style.cssText = 'font-size:12px;padding:5px 14px;flex:none;';
  b.addEventListener('click', () => { void retryLast(); });
  el.appendChild(b);
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
}

/** 把这轮最后一问重跑一遍（先把它后面写了一半的回答丢掉，免得挂出半截） */
async function retryLast(): Promise<void> {
  if (busy) { toast('正在回答，等这轮说完'); return; }
  const t = msTree(sessionId);
  let i = t.path.length - 1;
  while (i >= 0 && t.nodes[t.path[i]]?.role !== 'user') i -= 1;
  if (i < 0) return;
  const q = String(t.nodes[t.path[i]].content || '');
  const t2 = msTree(sessionId);
  t2.path = t2.path.slice(0, i + 1);
  msTreeSave(sessionId, t2);

  renderMsgs(false, { nid: t.path[i] });
  const ai = pushMsg('is-ai', '');
  const btn = document.getElementById('send') as HTMLButtonElement | null;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    await sayDirect(q, '', ai);
  } finally {
    busy = false;
    if (btn) btn.disabled = false;
    renderMsgs(true);
  }
}

async function say(): Promise<void> {
  const input = document.getElementById('say') as HTMLTextAreaElement | null;
  const btn = document.getElementById('send') as HTMLButtonElement | null;
  const raw = (input?.value || '').trim();
  if ((!raw && !atts.length) || busy) return;
  settleNid = null;                 /* 新一轮开始：上一轮"落到回答开头"的约定作废 */
  const sid = ensureMsSession();
  const ctx = contextLine();
  const att = attachToMessage(raw);
  const shown = raw || atts.map((a) => a.name).join('、');
  const histBlock = msHistoryBlock(sid);
  const text = [histBlock, ctx, att.text].filter(Boolean).join('\n');
  msHistPush(sid, 'user', atts.length ? `${shown}（附 ${atts.length} 个文件）` : raw);
  if (input) {
    input.value = '';
    /* 缩回一行（第三百八十二轮：发完还杵着 132px 高，得手动才回去） */
    input.style.height = '';
    input.classList.remove('is-multi');
  }
  pushMsg('is-user', atts.length ? `${shown}（附 ${atts.length} 个文件）` : raw);
  const images = att.images;
  atts = [];
  renderAtts();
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
      /* 一轮 = 一次手机侧对话；结束时如果改过东西，底部浮「撤销」条 */
      beginTurn();
      try { await sayDirect(att.text, ctx, ai, images); } finally {
        endTurn();
        /* 聊长了就把前面压成摘要（不阻塞这一轮） */
        try { void compactSession(ensureMsSession()); } catch (e) { /* 算了 */ }
      }
      return;
    }
    if (images.length) pushMsg('is-note', `「用电脑的 AI」发不了图（${images.length} 张跳过了）—— 想让它读图就切回手机自己的 AI`);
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
    /* 电脑那一轮回来的正文记进手机会话（不然下次拼历史就断了）。
       ⚠️ 只在这个分支记！手机自己那条路 `sayDirect` 已经记过了；
       原来放在 finally 里，于是**每轮都会存两条一模一样的回答**，
       表现就是：点「重新生成」时那条重复的回答冒出来，看着像"底下的消息被重新生成"。 */
    const reply = (ai?.textContent || '').trim();
    if (reply && reply !== '…') msHistPush(sid, 'assistant', reply);
  } catch (err) {
    ai?.remove();
    pushErrRetry('出错：' + (err instanceof Error ? err.message : String(err)));
  } finally {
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
        askText('改个名字', name, (n) => {
          if (mine) {
            msRename(id, n);
            if (id === sessionId) { sessionName = n; paintSessionName(); }
            renderSessDrawer();
          } else {
            void api('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: { kind: 'rename', id, name: n } }) })
              .then(() => renderSessDrawer());
          }
        });
        return;
      }
      if (act === 'copy') {
        /* 复制的是这段对话本身；电脑那份的正文不在这边，只能复制个空壳 */
        const s = msNew(name + ' 副本');
        if (mine) {
          /* 整棵树一起复制（连历史分支），不是只复制当前路径 */
          msTreeSave(s.id, JSON.parse(JSON.stringify(msTree(id))) as MsTree);
        }
        const list = msList();
        const hit = list.find((x) => x.id === s.id);
        if (hit) { hit.count = (msHist()[s.id] || []).length; msSaveList(list); }
        renderSessDrawer();
        return;
      }
      if (act === 'del') {
        askConfirm(`删掉「${name}」？这段对话就没了。`, () => {
          msSaveList(msList().filter((x) => x.id !== id));
          /* ⚠️ 只删这一个 key。以前是 `const all = msHist(); delete all[id]` 再整体写回去 ——
             msHist 返回的是**扁平数组**，写回 MS_HIST 等于把所有会话的树都冲掉
             （v3 不再兼容数组，那样一删就把别的会话也删了）。 */
          try {
            const raw = JSON.parse(localStorage.getItem(MS_HIST) || '{}') as Record<string, unknown>;
            delete raw[id];
            localStorage.setItem(MS_HIST, JSON.stringify(raw));
          } catch (e) { /* 满 */ }
          if (id === sessionId) {
            const rest = msList()[0];
            if (rest) { sessionId = rest.id; sessionName = rest.name; }
            else { const s2 = msNew('手机会话'); sessionId = s2.id; sessionName = s2.name; }
            try { localStorage.setItem('lk-session', sessionId); } catch (e) { /* 无痕 */ }
            paintSessionName();
            /* ⚠️ 这里原来漏了重画 —— 删掉当前会话后 `#msgs` 还挂着刚删那段的内容，
               看着就像「删了但记录还在」。删的是当前这段，界面必须跟着换。 */
            renderMsgs();
          }
          renderSessDrawer();
        }, '删掉');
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
      askText('新会话叫什么', '新会话', (name) => {
        const s = msNew(name);
        sessionId = s.id;
        sessionName = s.name;
        try { localStorage.setItem('lk-session', sessionId); } catch (e) { /* 无痕 */ }
        paintSessionName();
        /* 换了会话就得重画气泡区 —— 不然新建之后屏幕上还是上一段对话（第三百八十三轮） */
        renderMsgs();
        renderSessDrawer();
      });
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
  /* 表格包一层横向滚动容器：手机上宽表原来会被挤扁、右列被裁掉（第三百八十九轮） */
  const html = md.render(normalized)
    .replace(/\*\*([^*<>\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/<table>/g, '<div class="msgtable"><table>')
    .replace(/<\/table>/g, '</table></div>');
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
/** `<m/n>` 翻页器：只有兄弟多于 1 个才出现。
 *  m = 当前是第几个，n = 一共几个；左右箭头循环（到 n/n 再往右回 1/n）。 */
/* 三个图标（手写 SVG，24 网格，stroke 用 currentColor） */
const ICO_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M15 5.5A2.5 2.5 0 0 0 12.5 3H6.2A2.2 2.2 0 0 0 4 5.2v6.3A2.5 2.5 0 0 0 6.5 14"/></svg>';
const ICO_REGEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20 4.5V10h-5.5"/></svg>';
const ICO_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5h16"/><path d="M9.5 6.5V4.8A1.3 1.3 0 0 1 10.8 3.5h2.4a1.3 1.3 0 0 1 1.3 1.3v1.7"/><path d="M6.5 6.5 7.4 19a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5l.9-12.5"/><path d="M10.5 10.5v6M13.5 10.5v6"/></svg>';
const ICO_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4.1L19.4 8.7a2.1 2.1 0 0 0 0-3l-1.1-1.1a2.1 2.1 0 0 0-3 0L4 15.9V20z"/><path d="M13.8 6.6l3.6 3.6"/></svg>';

/** 图标行第一次被画出来的时间（用来判断「这条是不是刚到的」）。
 *  新出现的才播进场动画；切分支、重画历史不重播。 */
const footSeen = new Map<string, number>();

/** 画一条消息底部的图标行。刚到的节点加 `is-enter` 让它弹进来。
 *  ⚠️ 用「1.5 秒内算刚到的」而不是「画过一次就不播」：重新生成那条路
 *  `sayDirect` 收尾会 renderMsgs 一次、`doRegenerate` 的 finally 又画一次，
 *  只认第一次的话第二次重画就把动画抹掉了（用户什么都看不到）。 */
function putFoot(box: HTMLElement, n: MsNode, t: MsTree): void {
  const html = footHtml(n, t);
  if (!html) return;
  box.insertAdjacentHTML('beforeend', html);
  const el = box.lastElementChild as HTMLElement | null;
  if (!el || !el.classList.contains('mfoot')) return;
  const born = footSeen.get(n.id);
  if (born === undefined) footSeen.set(n.id, Date.now());
  if (born === undefined || Date.now() - born < 1500) el.classList.add('is-enter');
}

/** 流式时的「底部渐亮」：给气泡打 `.is-streaming`，靠 CSS 的贴底渐变遮罩（见 mobile.html ⑨）。
 *
 *  为什么不用逐字动画：正文每 16ms **整段重绘**（`renderAi` 每次重新渲染 markdown），
 *  刚包上的字符下一次重绘就没了 —— 第三百六十三轮那版 `.lk-tip` 就是这么白做的。
 *  遮罩是跟着元素盒子走的：字往下长 ⇒ 最下面那两行一直暗 ⇒ 被顶上去就自然全亮，连续无跳变。 */
function markStreaming(el: HTMLElement | null): void {
  el?.classList.add('is-streaming');
}



/** 气泡下面那一行：翻页器（有兄弟才出现）+ 图标按钮。
 *  AI 消息给三个（复制 / 重新生成 / 删除）；用户消息给三个（复制 / **修改** / 删除）。 */
function footHtml(n: MsNode, t: MsTree): string {
  if (n.role !== 'assistant' && n.role !== 'user') return '';
  const sib = siblingsOf(t, n.parent);
  let pager = '';
  if (sib.length >= 2) {
    const idx = sib.findIndex((x) => x.id === n.id) + 1;
    pager = '<span class="pager">'
      + `<button class="pager__b" style="--i:0" data-pager="-1" data-nid="${n.id}" aria-label="上一版">‹</button>`
      + `<span class="pager__n">${idx}/${sib.length}</span>`
      + `<button class="pager__b" style="--i:1" data-pager="1" data-nid="${n.id}" aria-label="下一版">›</button>`
      + '</span>';
  }
  const acts = n.role === 'assistant'
    ? [['copy', ICO_COPY, '复制'], ['regen', ICO_REGEN, '重新生成'], ['del', ICO_DEL, '删除']]
    : [['copy', ICO_COPY, '复制'], ['edit', ICO_EDIT, '修改'], ['del', ICO_DEL, '删除']];
  /* `--i` 是给图标错开落位用的（进场动画的 delay，见 mobile.html ⑩） */
  const btns = acts.map(([a, ico, label], i) =>
    `<button class="mtool" style="--i:${i + (pager ? 2 : 0)}" data-act="${a}" data-nid="${n.id}" aria-label="${label}" title="${label}">${ico}</button>`).join('');
  return `<div class="mfoot${n.role === 'user' ? ' mfoot--user' : ''}">${pager}${btns}</div>`;
}

/** 一闪而过的小提示（复制成功、已删除之类）。
 *  跟 showUndoToast 不共用：那个带「撤销」按钮、要占位，这个纯通知。 */
let toastEl: HTMLElement | null = null;
let toastTimer = 0;
function toast(text: string): void {
  const chat = document.getElementById('chat');
  const host: HTMLElement = (chat && chat.classList.contains('is-on') ? chat : document.body) as HTMLElement;
  toastEl?.remove();
  const el = document.createElement('div');
  el.className = 'lktoast';
  el.textContent = text;
  host.appendChild(el);
  toastEl = el;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.add('is-out');
    window.setTimeout(() => { el.remove(); if (toastEl === el) toastEl = null; }, 220);
  }, 1400) as unknown as number;
}

/* ──────────────────────────────────────────────────────────────
   消息长按菜单（第三百四十七轮）

   DeepSeek 移动端那套的阉割版：长按 → 整块菜单（复制 / 选择文本 /
   重新生成 / 删除），不要点赞朗读分享那些。
   默认 `user-select: none`，点「选择文本」才临时放开 —— 两个需求不冲突。
   ────────────────────────────────────────────────────────────── */

let msgMenuEl: HTMLElement | null = null;

/** 关掉菜单（先让它退场，再摘掉 DOM —— 动效规范：退场要干脆但不能硬切）。 */
function closeMsgMenu(): void {
  const el = msgMenuEl;
  msgMenuEl = null;
  document.querySelectorAll<HTMLElement>('.msg.is-selecting').forEach((x) => x.classList.remove('is-selecting'));
  if (el) {
    el.classList.add('is-off');
    window.setTimeout(() => el.remove(), 160);
  }
  try { window.getSelection()?.removeAllRanges(); } catch (e) { /* 忽略 */ }
}

function openMsgMenu(nid: string, x: number, y: number): void {
  closeMsgMenu();
  const openedAt = Date.now();
  const t = msTree(sessionId);
  const n = t.nodes[nid];
  if (!n) return;
  const isUser = n.role === 'user';

  const el = document.createElement('div');
  el.className = 'mmenu';
  el.innerHTML = [
    '<button data-act="copy">复制</button>',
    '<button data-act="select">选择文本</button>',
    isUser ? '<button data-act="edit">修改</button>' : '<button data-act="regen">重新生成</button>',
    '<button data-act="del" class="is-danger">删除</button>',
  ].filter(Boolean).join('');
  /* 菜单自己身上别让长按再触发系统菜单 / 再开一层 */
  el.addEventListener('contextmenu', (ev) => ev.preventDefault());
  document.body.appendChild(el);
  msgMenuEl = el;

  const w = el.offsetWidth || 150;
  const h = el.offsetHeight || 180;
  const left = Math.max(8, Math.min(x - w / 2, window.innerWidth - w - 8));
  const top = y + h + 24 > window.innerHeight ? Math.max(8, y - h - 10) : y + 10;
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  /* 列表一滚，菜单就悬在错的地方了 —— 直接关掉（手机上比"跟着滚"稳）。
     ⚠️ 晚 150ms 再挂：菜单刚开时上一次重画留下的 scroll 事件还没派发完，
     立刻挂会被那条陈旧事件关掉（第三百七十轮实测：菜单刚出现就没了）。 */
  window.setTimeout(() => {
    if (msgMenuEl !== el) return;
    document.getElementById('msgs')?.addEventListener('scroll', () => closeMsgMenu(), { passive: true, once: true });
  }, 150);

  el.querySelectorAll<HTMLElement>('button').forEach((b) => {
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const act = b.dataset.act;
      closeMsgMenu();
      if (act === 'copy') {
        void navigator.clipboard?.writeText(n.content).then(() => toast('已复制')).catch(() => toast('复制失败'));
        return;
      }
      if (act === 'select') {
        const node = document.querySelector<HTMLElement>(`.msg[data-nid="${nid}"]`);
        if (!node) return;
        node.classList.add('is-selecting');
        const range = document.createRange();
        range.selectNodeContents(node);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        return;
      }
      if (act === 'edit') { void doEditUser(nid); return; }
      if (act === 'regen') { void doRegenerate(nid); return; }
      if (act === 'del') {
        askConfirm('删掉这一轮？这条和它后面的都会没。', () => {
          /* 钉住删完剩下那段（不跳到底、也不跳顶） */
          const up = msDeleteTurn(sessionId, nid, true);
          renderMsgs(false, up ? { nid: up } : undefined);
          toast('已删除');
        });
      }
    });
  });

  setTimeout(() => {
    const off = (ev: MouseEvent): void => {
      /* ⚠️ 长按松手会补一次 click（定时器那条路必踩）：不忽略的话，
         菜单刚弹出来就被自己关掉（第三百七十轮实测：弹了 20ms 就没了）。 */
      if (Date.now() - openedAt < 400) return;
      if (msgMenuEl && !msgMenuEl.contains(ev.target as Node)) {
        closeMsgMenu();
        document.removeEventListener('click', off);
      }
    };
    document.addEventListener('click', off);
  }, 0);
}

/** 重新生成某一条 AI 回答。
 *
 *  做法：**把 path 截到这条回答那一格之前**（它自己离开时间线），然后走正常的一问一答。
 *  旧回答留在 `nodes` 里，成了同一父节点下的另一个孩子 ⇒ 自动变成 `<2/2>` 的第二版。
 *
 *  ⚠️ 别"预建一个空 assistant 当叶子"：这一轮只要调了工具，push 出去的东西
 *  就会把指针挪走，那个空节点掉出 path，最后的回答写进去也显示不出来
 *  （用户 2026-12-09 报的「旧消息还在」就是这个）。
 */
async function doRegenerate(nid: string): Promise<void> {
  if (busy) { toast('正在回答，等这轮说完'); return; }
  settleNid = null;
  const t = msTree(sessionId);
  const n = t.nodes[nid];
  if (!n) return;
  if (n.role !== 'assistant') { toast('只有 AI 的回答能重新生成'); return; }
  const idx = t.path.indexOf(nid);
  if (idx < 0) { toast('这条已经不在当前时间线上了'); return; }

  const ask = n.parent ? String(t.nodes[n.parent]?.content || '') : '';

  /* 旧回答让位：path 退到它自己那一格之前，新一轮的 push 就挂在同一个提问下。
     重画时钉住那条提问 —— 否则那个位置会跳一下。 */
  t.path = t.path.slice(0, idx);
  msTreeSave(sessionId, t);

  renderMsgs(false, n.parent ? { nid: n.parent } : undefined);
  const ai = pushMsg('is-ai', '');
  busy = true;
  try {
    await sayDirect(ask, '', ai);
  } finally {
    busy = false;
    renderMsgs(true);      /* 上面那次已经落到该在的位置了，别再多跳一次 */
  }
}

/** 改自己发过的一条消息（第三百六十二轮）—— 分叉的另一半。
 *
 *  跟「重新生成」是同一件事的两个方向：**在同一个父节点下再挂一个 user**，
 *  旧的退成兄弟（`<m/n>` 切回来还在）。v3 的 path 让这件事很轻：
 *  截到那条之前 → push 新提问 → 正常一问一答。
 *
 *  ⚠️ 改完必须重答：下面挂着的那些回答是对**旧问题**说的，留着就是错的。
 *  （这也是它比「重新生成」更该自动跑一轮的原因。）
 */
async function doEditUser(nid: string): Promise<void> {
  if (busy) { toast('正在回答，等这轮说完'); return; }
  settleNid = null;
  const t = msTree(sessionId);
  const n = t.nodes[nid];
  if (!n) return;
  if (n.role !== 'user') { toast('只有自己发的消息能改'); return; }
  const idx = t.path.indexOf(nid);
  if (idx < 0) { toast('这条已经不在当前时间线上了'); return; }

  askLong('改这条消息', n.content, (text) => {
    const raw = text.trim();
    if (!raw || raw === n.content) return;
    void (async () => {
      if (busy) { toast('正在回答，等这轮说完'); return; }
      const t2 = msTree(sessionId);
      /* 弹框期间时间线可能被翻页改了：位置不对就当没点 */
      if (t2.path.indexOf(nid) !== idx) { toast('这条时间线刚变过，再点一次'); return; }
      t2.path = t2.path.slice(0, idx);
      msTreeSave(sessionId, t2);

      const uid = msHistPush(sessionId, 'user', raw);
      /* 钉住新提问：改完那一眼应该停在"我刚改的那条"上，不是被甩到底 */
      renderMsgs(false, uid ? { nid: uid } : undefined);
      /* 新提问单独弹一下：renderMsgs 画的是"还原现场"，默认不播进场动画 */
      const mine = document.querySelector<HTMLElement>(`.msg[data-nid="${uid}"]`);
      mine?.classList.add('is-fresh');
      const ai = pushMsg('is-ai', '');
      const btn = document.getElementById('send') as HTMLButtonElement | null;
      busy = true;
      if (btn) btn.disabled = true;
      try {
        beginTurn();
        try { await sayDirect(raw, '', ai); } finally { endTurn(); }
      } finally {
        busy = false;
        if (btn) btn.disabled = false;
        renderMsgs(true);    /* 保住"落到回答第一行"那次定位，别多跳一次 */
        try { void compactSession(ensureMsSession()); } catch (e) { /* 算了 */ }
      }
    })();
  });
}

/** 给 `#msgs` 挂长按 + 翻页点击（只挂一次）。 */
function bindMsgGestures(box: HTMLElement): void {
  if (box.dataset.gestures === '1') return;
  box.dataset.gestures = '1';

  let timer = 0;
  let startX = 0;
  let startY = 0;
  let target: HTMLElement | null = null;

  const cancel = (): void => {
    if (timer) { clearTimeout(timer); timer = 0; }
    target = null;
  };

  box.addEventListener('pointerdown', (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('.msg[data-nid]');
    if (!el) return;
    cancel();
    target = el;
    startX = ev.clientX;
    startY = ev.clientY;
    timer = window.setTimeout(() => {
      timer = 0;
      if (target) openMsgMenu(String(target.dataset.nid), startX, startY);
    }, 480) as unknown as number;
  }, { passive: true });

  box.addEventListener('pointermove', (ev) => {
    if (!timer) return;
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 12) cancel();
  }, { passive: true });
  box.addEventListener('pointerup', cancel, { passive: true });
  box.addEventListener('pointercancel', cancel, { passive: true });

  /* ⚠️ 关键：不拦 contextmenu 的话，安卓/浏览器长按会先弹**它自己**的菜单
     （全选 / 复制 / 搜索 / 发其他设备 / 翻译…），我们的 .mmenu 根本没机会出来。
     用户 2026-12-09 截图就是这个现象。
     但「选择文本」那步要允许原生菜单（复制/全选就在里面），所以按 is-selecting 放行。 */
  box.addEventListener('contextmenu', (ev) => {
    const sel = (ev.target as HTMLElement).closest<HTMLElement>('.msg.is-selecting');
    if (sel) return;                       /* 正在选字：让原生菜单出来（复制/全选在里面） */
    const el = (ev.target as HTMLElement).closest<HTMLElement>('.msg[data-nid]');
    ev.preventDefault();
    if (el) openMsgMenu(String(el.dataset.nid), ev.clientX, ev.clientY);
  });

  /* 桌面浏览器 / 支持 hover 的设备没有 contextmenu 长按：保留定时器兜底，
     但阈值放到 520ms，跟手机长按的手感对齐。 */

  box.addEventListener('click', (ev) => {
    /* ① 翻页器 */
    const pb = (ev.target as HTMLElement).closest<HTMLElement>('[data-pager]');
    if (pb) {
      ev.stopPropagation();
      const nid = String(pb.dataset.nid || '');
      const delta = Number(pb.dataset.pager) || 0;
      const foot = pb.closest<HTMLElement>('.mfoot');
      if (nid && delta) {
        const moved = msSwitchSibling(sessionId, nid, delta);
        /* 把这排图标行原样钉住：按键不动，换掉的是它上面那段 */
        if (moved) { renderMsgs(true, { row: foot }); flashMsgs(); }
      }
      return;
    }
    /* ② 思考折叠条：展开 / 收起（状态记在 openThinks 里，重绘不丢） */
    const tk = (ev.target as HTMLElement).closest<HTMLElement>('[data-think-toggle]');
    if (tk) {
      ev.preventDefault();
      const key = String(tk.dataset.thinkToggle || '');
      const wrap = tk.closest<HTMLElement>('.think');
      if (!wrap) return;
      if (openThinks.has(key)) { openThinks.delete(key); wrap.classList.remove('is-open'); }
      else { openThinks.add(key); wrap.classList.add('is-open'); }
      return;
    }

    /* ③ 底部图标：复制 / 修改（用户消息）/ 重新生成（AI）/ 删除 */
    const tb = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!tb) return;
    ev.stopPropagation();
    const act = String(tb.dataset.act || '');
    const nid = String(tb.dataset.nid || '');
    const n = msTree(sessionId).nodes[nid];
    if (!n) return;
    if (act === 'copy') {
      void navigator.clipboard?.writeText(n.content).then(() => toast('已复制')).catch(() => toast('复制失败'));
      return;
    }
    if (act === 'edit') { void doEditUser(nid); return; }
    if (act === 'regen') { void doRegenerate(nid); return; }
    if (act === 'del') {
      askConfirm('删掉这一轮？这条和它后面的都会没。', () => {
        /* 钉住删完剩下那段（不跳到底、也不跳顶） */
        const up = msDeleteTurn(sessionId, nid, true);
        renderMsgs(false, up ? { nid: up } : undefined);
        toast('已删除');
      });
    }
  });
}

/** 整片换内容（切分支）时给消息区一次淡入 —— 不然是硬切（动效规范第 1 条）。
 *  只动 opacity，不碰滚动锚点，也不重排。 */
function flashMsgs(): void {
  const box = document.getElementById('msgs');
  if (!box) return;
  box.classList.remove('is-swap');
  void box.offsetWidth;           /* 读一次布局，让动画能重新播 */
  box.classList.add('is-swap');
  window.setTimeout(() => box.classList.remove('is-swap'), 520);
}

/** 生成完之后，视角要落在这条回答的第一行（第三百六十六轮）。
 *  在 `sayDirect` 里写入，`renderMsgs` 末尾消费 —— 因为一次生成可能连着重画好几次
 *  （`sayDirect` 收尾一次、`doRegenerate` 的 finally 又一次），落在最后那次才行。
 *  短回答不搬（本来就在视野里，搬了反而把上一轮挤出去）。 */
let settleNid: string | null = null;

/** 重画消息列表。
 *
 *  滚动怎么恢复 —— 两个层次：
 *    · `pin.row`：**把某一排钉在视口里不动**（第三百六十五轮）。点翻页键就把那排图标行
 *      直接传进来 —— 换完以后那一格还在同一个位置，于是按键原地不动、内容是它上面那段换掉。
 *    · `pin.nid`：钉某一格（删一轮之后钉住剩下的那段）。
 *    · `keepScroll`：都没有时的兜底，钉「视口顶端那条消息」。
 *
 *  内容变短撑不住原位时浏览器会钳到边界，这正是「被边缘钳制」的效果。 */
function renderMsgs(
  keepScroll = false,
  pin?: { row?: HTMLElement | null; nid?: string; part?: 'msg' | 'foot' },
): void {
  const box = document.getElementById('msgs');
  if (!box) return;
  bindMsgGestures(box);
  const keepTop = keepScroll ? box.scrollTop : -1;
  const boxTop = box.getBoundingClientRect().top;
  const rowsNow = (): HTMLElement[] => Array.from(box.querySelectorAll<HTMLElement>('.msg[data-nid]'));
  /** 按 nid 取那一行（`foot` = 它下面那排图标 / 翻页器） */
  const rowOf = (nid: string, part?: 'msg' | 'foot'): HTMLElement | null => {
    const el = box.querySelector<HTMLElement>(`.msg[data-nid="${nid}"]`);
    if (!el) return null;
    if (part !== 'foot') return el;
    const nx = el.nextElementSibling as HTMLElement | null;
    return nx && nx.classList.contains('mfoot') ? nx : el;
  };

  /** `at()`：重画之后再去取"要钉的那一排"（位置可能在画的过程中变） */
  let anchor: { at: () => HTMLElement | null; offset: number } | null = null;

  if (pin?.row && pin.row.isConnected) {
    /* 按「槽位」钉：翻页切的是同一位上的另一版，所以重画后照旧取这一排 */
    const row = pin.row;
    const isFoot = row.classList.contains('mfoot');
    const msg = (isFoot ? row.previousElementSibling : row) as HTMLElement | null;
    const idx = msg ? rowsNow().indexOf(msg) : -1;
    if (idx >= 0) {
      anchor = {
        offset: row.getBoundingClientRect().top - boxTop,
        at: () => {
          const m = rowsNow()[idx];
          if (!m) return null;
          const f = m.nextElementSibling as HTMLElement | null;
          return isFoot && f && f.classList.contains('mfoot') ? f : m;
        },
      };
    }
  } else if (pin?.nid) {
    const row = rowOf(pin.nid, pin.part);
    if (row) {
      anchor = {
        offset: row.getBoundingClientRect().top - boxTop,
        at: () => rowOf(pin.nid as string, pin.part),
      };
    }
  } else if (keepScroll) {
    for (const r of rowsNow()) {
      const rt = r.getBoundingClientRect().top;
      if (rt >= boxTop - 1) {
        const nid = String(r.dataset.nid);
        anchor = { offset: rt - boxTop, at: () => rowOf(nid) };
        break;
      }
    }
  }
  box.innerHTML = '';

  const t = msTree(sessionId);
  /* 走当前路径（带 id），不是走扁平数组 —— 翻页器和长按菜单都需要 id。
     v3 里 path 就是唯一真相，不用再从叶子回溯。 */
  for (const n of msPath(t)) {
    if (n.tools) {
      const note = document.createElement('div');
      note.className = 'toolnote toolnote--plain';
      note.textContent = n.tools;
      note.style.animation = 'none';
      box.appendChild(note);
    }
    if (n.role === 'user') {
      const el = pushMsg('is-user', n.content, false);
      if (el) el.dataset.nid = n.id;
      putFoot(box, n, t);
      continue;
    }
    /* ⚠️ 有些供应商会把 reasoning 也塞进 content，于是折叠条下面又重复一遍思考。
       按"思考开头 30 字"去重，宁可多剥一次也别重复。 */
    const clean = stripToolNoise(stripReasoningFromContent(n.content, n.reasoning));
    if (!clean.trim()) continue;
    const el = pushMsg('is-ai', '', false);
    if (el) {
      el.classList.add('doc');
      el.dataset.nid = n.id;
      const th = n.reasoning ? thinkHtml(n.reasoning) : '';
      el.innerHTML = th + renderAi(clean);
      bindAiLinks(el);
    }
    putFoot(box, n, t);
  }
  /* 恢复滚动位置：优先钉住刚才那一排（翻页键 / 动手那一条），否则退回"视口顶端那条" */
  if (anchor) {
    const row = anchor.at();
    if (row) {
      const delta = row.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
      box.scrollTop = box.scrollTop + delta;   /* 超范围时浏览器自动钳制 */
      return;
    }
  }
  if (keepScroll) {
    if (keepTop >= 0) box.scrollTop = keepTop;
    return;
  }
  /* 生成完了：落到这条回答的第一行（明显比视口长的才搬，短的本来就在视野里） */
  if (settleNid) {
    const row = rowOf(settleNid);
    if (row && row.getBoundingClientRect().height > box.clientHeight * 0.6) {
      const delta = row.getBoundingClientRect().top - box.getBoundingClientRect().top - 10;
      box.scrollTop = box.scrollTop + delta;      /* 留一行呼吸 */
      return;
    }
    settleNid = null;
  }
  box.scrollTop = box.scrollHeight;
}

/** 在**指定的**滚动容器里把 `el` 滚到该在的位置。
 *  ⚠️ 绝对不要用 `el.scrollIntoView()`：它会连**所有祖先**一起滚。第三百零四轮把四个 tab
 *  放进一条 400% 宽的轨道后，时间线那边每滚一下都把整条轨道（以及 document）横着拱 59px ——
 *  地图右边缺一条、卡片右侧被切就是这么来的。 */
function scrollWithin(
  scroller: HTMLElement | null,
  el: HTMLElement | null,
  block: 'start' | 'center' | 'nearest' = 'nearest',
  smooth = false,
): void {
  if (!scroller || !el) return;
  const sr = scroller.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  let top = 0;
  if (block === 'start') top = er.top - sr.top;
  else if (block === 'center') top = er.top - sr.top - (sr.height - er.height) / 2;
  else {
    if (er.top < sr.top) top = er.top - sr.top;
    else if (er.bottom > sr.bottom) top = er.bottom - sr.bottom;
    else return;                       /* 已经露出来了，别动 */
  }
  scroller.scrollTo({ top: scroller.scrollTop + top, behavior: smooth ? 'smooth' : 'auto' });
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
      const scroller = (document.querySelector('#sheet .sheet__body') as HTMLElement | null) || root;
      scrollWithin(scroller, mark, 'center', true);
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
void initBackButton();
initEdgeBounce();
void (async () => {
  if (!token()) { renderLogin(); return; }
  try { await load(true); } catch (e) { renderLogin(); }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void load(true);
  });
})();
