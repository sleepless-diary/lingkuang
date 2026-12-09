/** 灵框 · 手机对账面板（第三百六十八轮）
 *
 *  用户：「桌面端没有对账面板（现在只有手机端能看差异）」。
 *
 *  数据从哪来：**手机打开「对账」时推一份快照过来**（`POST /api/phone-state` → 主进程落
 *  `userData/phone-state.json`）。快照里只有两样东西：
 *    · `rows` —— 手机自己算好的「手机这边改了哪些」（手机 vs 基线）
 *    · `base` —— 基线的紧凑表（key + 名字 + 种类 + 正文指纹 32 位哈希）
 *  电脑拿自己现在的 store 跟这份基线比，就得到「只有电脑变」；两边都出现在变更里的就是「两边都变」。
 *
 *  ⚠️ 只读面板：**动作还在手机上做**（那边的按钮才是真正推/拉的地方）。
 *  这里要的是"在电脑上能一眼看见差在哪"，而不是再造一套合并逻辑 —— 两套逻辑一定会漂。
 */

import type { Store } from '../store/store';

const PANEL_ID = 'lk-phone-recon';
let openEl: HTMLElement | null = null;

export function isPhoneReconPanelOpen(): boolean {
  return !!openEl && document.body.contains(openEl);
}

export function closePhoneReconPanel(): void {
  if (!openEl) return;
  const el = openEl;
  openEl = null;
  el.remove();
  window.dispatchEvent(new CustomEvent('lingkuang-panel', { detail: { id: 'phonerecon', open: false } }));
}

interface SnapRow { id: string; name: string; tag: 'add' | 'change' | 'del'; kind?: string }
interface SnapBase { k: string; n: string; kd: string; fp: string }
interface Snap { at?: number; rows?: SnapRow[]; base?: SnapBase[] }

/** 跟手机一个规矩：正文比对前把「电脑那边的 `#正文：` 那行」剥掉、统一换行、去首尾空白 */
function normDoc(t: string): string {
  return String(t || '').replace(/^\s*#正文[：:]\s*/, '').replace(/\r\n/g, '\n').trim();
}

function fpOf(t?: string): string {
  const s = normDoc(String(t || ''));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36) + ':' + s.length;
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);

/** 电脑这一侧的变化：store 现在这份 vs 手机传来的基线 */
function deskRows(store: Store, base: SnapBase[]): SnapRow[] {
  const b = new Map(base.map((x) => [x.k, x]));
  const cur = new Map<string, { name: string; fp: string; kind: string }>();
  type WsLike = {
    entities?: Record<string, { name: string; doc?: string }>;
    timelines?: Record<string, { nodes?: { title: string; doc?: string }[] }>;
  };
  for (const [world, wsRaw] of Object.entries(store.data.worldsets || {})) {
    const ws = wsRaw as unknown as WsLike;
    for (const e of Object.values(ws.entities || {})) {
      cur.set(`${world}\u0000entity\u0000${e.name}`, { name: e.name, fp: fpOf(e.doc), kind: 'entity' });
    }
    for (const tl of Object.values(ws.timelines || {})) {
      for (const n of tl.nodes || []) {
        cur.set(`${world}\u0000node\u0000${n.title}`, { name: n.title, fp: fpOf(n.doc), kind: 'node' });
      }
    }
  }
  const out: SnapRow[] = [];
  for (const [k, v] of cur) {
    const old = b.get(k);
    if (!old) out.push({ id: k, name: v.name, tag: 'add', kind: v.kind });
    else if (old.fp !== v.fp) out.push({ id: k, name: v.name, tag: 'change', kind: v.kind });
  }
  for (const [k, old] of b) if (!cur.has(k)) out.push({ id: k, name: old.n, tag: 'del', kind: old.kd });
  return out;
}

function rowsHtml(rows: SnapRow[], empty: string): string {
  if (!rows.length) return `<p class="cfghint" style="margin:0">${empty}</p>`;
  const sign = { add: '+', change: '~', del: '−' } as const;
  const cap = rows.slice(0, 40);
  const more = rows.length > cap.length
    ? `<p class="cfghint" style="margin:4px 0 0">…还有 ${rows.length - cap.length} 条</p>` : '';
  return cap.map((r) => `<div class="recon-row"><span class="tag">${sign[r.tag]}</span>`
    + `<span class="nm">${esc(r.name)}${r.kind === 'marker' ? '<i class="recon-mark">标记</i>'
      : r.kind === 'shape' ? '<i class="recon-mark">区域/线</i>' : ''}</span></div>`).join('') + more;
}

function fmtAt(at?: number): string {
  if (!at) return '（没记时间）';
  const d = new Date(at);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function openPhoneReconPanel(store: Store): () => void {
  closePhoneReconPanel();

  const overlay = document.createElement('div');
  overlay.id = PANEL_ID;
  overlay.className = 'lk-overlay-in';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:1800;background:rgba(15,15,17,.45);display:flex;align-items:center;justify-content:center;padding:32px;';

  const card = document.createElement('div');
  card.className = 'lk-pop-in';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', '手机对账');
  card.style.cssText =
    'width:640px;height:min(70vh,560px);max-width:100%;max-height:100%;display:flex;flex-direction:column;'
    + 'overflow:hidden;background:var(--surface);color:var(--fg);border:1px solid var(--border-strong);'
    + 'border-radius:var(--radius-lg);box-shadow:var(--elev-raised);';

  card.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border);">
      <h2 style="margin:0;font-size:15px;font-weight:600;">手机对账</h2>
      <span id="lk-pr-at" class="cfghint" style="margin:0;flex:1;"></span>
      <button class="plain" id="lk-pr-refresh" style="font-size:12px;padding:6px 12px;">刷新</button>
      <button class="plain" id="lk-pr-close" style="font-size:12px;padding:6px 12px;">返回</button>
    </div>
    <div id="lk-pr-body" style="flex:1;overflow:auto;padding:14px 16px;"></div>`;

  overlay.appendChild(card);
  document.body.appendChild(overlay);
  openEl = overlay;

  const body = card.querySelector('#lk-pr-body') as HTMLElement;
  const atEl = card.querySelector('#lk-pr-at') as HTMLElement;

  const paint = (snap: Snap | null): void => {
    if (!snap || !snap.base) {
      atEl.textContent = '';
      body.innerHTML = '<p class="cfghint" style="margin:0 0 8px">还没收到手机的快照。</p>'
        + '<p class="cfghint" style="margin:0">在手机上打开「AI → 实验室 → 设置」，对账那块会顺手推一份过来。</p>';
      return;
    }
    const phoneRows = snap.rows || [];
    const desk = deskRows(store, snap.base);
    const both = desk.filter((r) => phoneRows.some((p) => p.id === r.id));
    const bothIds = new Set(both.map((r) => r.id));
    const pOnly = phoneRows.filter((r) => !bothIds.has(r.id));
    const dOnly = desk.filter((r) => !bothIds.has(r.id));
    atEl.textContent = `快照 ${fmtAt(snap.at)}`;
    body.innerHTML = `
      <p class="cfghint" style="margin:0 0 10px">只有手机变了 ${pOnly.length} 条 · 只有电脑变了 ${dOnly.length} 条 · 两边都变了 ${both.length} 条</p>
      <p class="cfghint" style="margin:12px 0 4px">手机这边：</p>${rowsHtml(pOnly, '手机没改过什么。')}
      <p class="cfghint" style="margin:12px 0 4px">电脑这边：</p>${rowsHtml(dOnly, '电脑没改过什么。')}
      <p class="cfghint" style="margin:12px 0 4px">两边都动过（要挑一个）：</p>${rowsHtml(both, '没有冲突的条目。')}
      <p class="cfghint" style="margin:14px 0 0">动作在手机上做（推/拉/AI 挑都在那边的对账块里）。这份只看。</p>`;
  };

  const load = async (): Promise<void> => {
    const snap = await (window as any).lingkuangAPI?.phoneRecon?.();
    paint(snap as Snap | null);
  };

  card.querySelector('#lk-pr-close')!.addEventListener('click', () => closePhoneReconPanel());
  card.querySelector('#lk-pr-refresh')!.addEventListener('click', () => { void load(); });
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closePhoneReconPanel(); });
  const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') closePhoneReconPanel(); };
  document.addEventListener('keydown', onKey);

  void load();
  window.dispatchEvent(new CustomEvent('lingkuang-panel', { detail: { id: 'phonerecon', open: true } }));

  return () => document.removeEventListener('keydown', onKey);
}
