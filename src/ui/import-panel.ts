/** 灵框 · 导入散文件（悬浮面板）
 *
 *  用户 2026-11-28 定的目标人群：「已经在纸上写好一点文件的人，或者像我桌面的文本文件夹里面的，
 *  就几个 TXT 文件的人，缺少整理和检索能力的」。所以入口不是"新建世界向导"，是**选一个文件夹**：
 *
 *    选文件夹 → 看出候选读法（选项名写结果："5 个世界 · 110 条设定 · 24 条时间线"）
 *    → 勾掉不要的 → 导入 → 原文件进 `_原始/`、读法记进 `.lingkuang/import-profile.json`
 *
 *  三步的实际工作全在主进程的 `md-import.js`（切块 / 分类 / 计划 / 落盘都是纯函数，有守卫）；
 *  这里只负责：摆出来、让人勾、点一下。
 *
 *  ⚠️ 面板挂在 `document.body` 上（与设置面板同一套理由：主区不动，关掉就回到原处）。 */

import type { Store } from '../store/store';

const PANEL_ID = 'lk-import-panel';
let openEl: HTMLElement | null = null;
let disposeInner: (() => void) | null = null;

interface Picked { name: string; text: string }
interface Entry { title: string; fieldCount: number; bodyLen: number }
interface World { name: string; entries: Entry[]; timeline: { year: number; title: string }[]; story: { title: string }[] }
interface Slim { counts: { worlds: number; entries: number; timeline: number; story: number }; worlds: World[] }
interface Candidate { id: string; label: string; counts: Slim['counts']; plan: Slim; profile: unknown }

export function isImportPanelOpen(): boolean {
  return !!openEl && document.body.contains(openEl);
}

export function closeImportPanel(): void {
  if (!openEl) return;
  const el = openEl;
  openEl = null;
  disposeInner?.();
  disposeInner = null;
  el.remove();
  window.dispatchEvent(new CustomEvent('lingkuang-panel', { detail: { id: 'import', open: false } }));
}

function mk<K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (style) el.style.cssText = style;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function openImportPanel(_store: Store): () => void {
  closeImportPanel();
  const api = (window as any).lingkuangAPI;

  const overlay = mk('div', 'position:fixed;inset:0;z-index:1800;background:rgba(15,15,17,.45);display:flex;align-items:center;justify-content:center;padding:32px;');
  overlay.id = PANEL_ID;
  overlay.className = 'lk-overlay-in';

  const card = mk('div', 'width:760px;height:min(78vh,640px);max-width:100%;max-height:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--surface);color:var(--fg);border:1px solid var(--border-strong);border-radius:var(--radius-lg);box-shadow:var(--elev-raised);');
  card.className = 'lk-pop-in';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', '导入散文件');

  const head = mk('div', 'display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--border);flex-shrink:0;');
  head.appendChild(mk('div', 'font-size:var(--text-base);font-weight:600;', '导入散文件'));
  const closeB = mk('button', 'margin-left:auto;background:transparent;border:1px solid var(--border);color:var(--fg-2);border-radius:var(--radius-sm);width:24px;height:24px;line-height:1;font-size:15px;cursor:pointer;flex-shrink:0;', '×');
  closeB.id = 'lk-import-close';
  closeB.title = '关闭（Esc）';
  head.appendChild(closeB);

  const body = mk('div', 'flex:1;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:12px;');
  const foot = mk('div', 'display:flex;align-items:center;gap:10px;padding:10px 14px;border-top:1px solid var(--border);flex-shrink:0;');
  card.append(head, body, foot);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  /* ── 状态 ── */
  let dir = '';
  let files: Picked[] = [];
  let cands: Candidate[] = [];
  let chosen = 0;
  let skip = new Set<string>();          /* `世界|标题` */
  let busy = false;

  const btn = (text: string, primary = false): HTMLButtonElement => {
    const b = mk('button', `padding:5px 12px;border-radius:var(--radius-sm);font-size:var(--text-sm);cursor:pointer;border:1px solid ${primary ? 'var(--accent)' : 'var(--border)'};background:${primary ? 'var(--accent)' : 'transparent'};color:${primary ? 'var(--accent-on)' : 'var(--fg)'};`);
    b.type = 'button';
    b.textContent = text;
    return b;
  };

  const render = (): void => {
    body.textContent = '';
    foot.textContent = '';

    /* ① 选文件夹 */
    const row = mk('div', 'display:flex;align-items:center;gap:10px;');
    const pick = btn(files.length ? '换一个文件夹' : '选择文件夹…');
    pick.id = 'lk-import-pick';
    pick.addEventListener('click', () => { void doPick(); });
    row.appendChild(pick);
    row.appendChild(mk('div', 'font-size:var(--text-xs);color:var(--fg-2);', files.length ? `${dir}　·　${files.length} 个文件` : '选一个放着 .txt / .md 的文件夹（原文件不会被改动）'));
    body.appendChild(row);

    if (!files.length) {
      body.appendChild(mk('div', 'font-size:var(--text-xs);color:var(--fg-2);line-height:1.7;',
        '灵框会先看一遍这些文件，给出「这样读会得到什么」——你再勾掉不要的。原文件会原样复制到 `_原始/`。'));
      foot.appendChild(mk('div', 'font-size:var(--text-xs);color:var(--fg-2);', '还没选文件'));
      return;
    }

    /* ② 候选读法 */
    body.appendChild(mk('div', 'font-size:var(--text-xs);color:var(--fg-2);margin-top:2px;', '怎么读这批文件'));
    const list = mk('div', 'display:flex;flex-direction:column;gap:6px;');
    cands.forEach((c, i) => {
      const line = mk('label', `display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid ${i === chosen ? 'var(--accent)' : 'var(--border)'};border-radius:var(--radius-sm);cursor:pointer;font-size:var(--text-sm);`);
      const radio = mk('input', 'margin:0;');
      radio.type = 'radio';
      radio.name = 'lk-import-mode';
      radio.checked = i === chosen;
      radio.dataset.mode = String(i);
      line.appendChild(radio);
      line.appendChild(mk('span', 'color:var(--fg);', c.label));
      list.appendChild(line);
    });
    body.appendChild(list);

    /* ③ 计划：按世界分组，条目可勾掉 */
    const plan = cands[chosen]?.plan;
    if (plan) {
      const wrap = mk('div', 'display:flex;flex-direction:column;gap:10px;margin-top:4px;');
      for (const w of plan.worlds) {
        const box = mk('div', 'border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:8px 10px;');
        const title = mk('div', 'display:flex;align-items:center;gap:8px;font-size:var(--text-sm);font-weight:600;');
        title.appendChild(mk('span', 'color:var(--fg);', w.name));
        const meta = [w.entries.length ? `${w.entries.length} 条设定` : '', w.timeline.length ? `${w.timeline.length} 条时间线` : '', w.story.length ? `${w.story.length} 段故事` : ''].filter(Boolean).join(' · ');
        title.appendChild(mk('span', 'font-size:var(--text-2xs);color:var(--fg-2);font-weight:400;', meta));
        box.appendChild(title);

        for (const e of w.entries) {
          const key = `${w.name}|${e.title}`;
          const line = mk('label', 'display:flex;align-items:center;gap:6px;font-size:var(--text-xs);color:var(--fg-2);padding:1px 0;cursor:pointer;');
          const cb = mk('input', 'margin:0;');
          cb.type = 'checkbox';
          cb.checked = !skip.has(key);
          cb.dataset.entry = key;
          line.appendChild(cb);
          line.appendChild(mk('span', '', e.title));
          line.appendChild(mk('span', 'color:var(--muted);', `${e.bodyLen} 字${e.fieldCount ? ` · ${e.fieldCount} 字段` : ''}`));
          box.appendChild(line);
        }
        if (w.timeline.length) {
          box.appendChild(mk('div', 'font-size:var(--text-2xs);color:var(--muted);margin-top:4px;', `时间线：${w.timeline.slice(0, 6).map((t) => `${t.year} ${t.title}`).join(' · ')}${w.timeline.length > 6 ? ' …' : ''}`));
        }
        for (const s of w.story) {
          box.appendChild(mk('div', 'font-size:var(--text-2xs);color:var(--fg-2);padding:1px 0;', `故事：${s.title}`));
        }
        wrap.appendChild(box);
      }
      body.appendChild(wrap);
    }

    /* ④ 底部 */
    const total = plan ? plan.worlds.reduce((n, w) => n + w.entries.filter((e) => !skip.has(`${w.name}|${e.title}`)).length, 0) : 0;
    foot.appendChild(mk('div', 'font-size:var(--text-xs);color:var(--fg-2);', `会写入 ${total} 条设定 + 时间线 + 原件（已有同名文件不覆盖）`));
    const go = btn(busy ? '正在导入…' : '导入', true);
    go.id = 'lk-import-go';
    go.disabled = busy || total === 0;
    go.addEventListener('click', () => { void doApply(); });
    foot.appendChild(go);
    const cancel = btn('取消');
    cancel.addEventListener('click', () => closeImportPanel());
    foot.appendChild(cancel);
  };

  async function doPick(): Promise<void> {
    const r = await api?.importPick?.(dir || undefined);
    if (!r || !r.ok) {
      if (r && !r.canceled) alert(r.error || '选文件夹失败');
      return;
    }
    dir = r.dir;
    files = r.files || [];
    skip = new Set();
    chosen = 0;
    cands = [];
    render();
    const p = await api?.importPlan?.(files);
    if (p && p.ok) {
      cands = p.candidates || [];
      /* 记住上一次：上次用的是哪套读法，这次默认就选它 */
      const i = cands.findIndex((c) => c.id === p.savedCandidate);
      if (i >= 0) chosen = i;
    } else if (p) alert(p.error || '分析失败');
    render();
  }

  async function doApply(): Promise<void> {
    if (busy) return;
    busy = true;
    render();
    const c = cands[chosen];
    /* 把"选的哪套读法"一起记下 —— 下次导入同一批文件默认还选它 */
    const prof = { ...((c && c.profile) || { version: 1 }), candidateId: (c && c.id) || 'auto' };
    const r = await api?.importApply?.(files, prof, [...skip]);
    busy = false;
    if (!r || !r.ok) { alert((r && r.error) || '导入失败'); render(); return; }
    closeImportPanel();
    window.location.reload();     /* 世界/条目都变了，整棵数据要重建（与"读法变了"同一个理由） */
  }

  /* 事件：勾选 / 换读法（委托，避免每次重画绑一堆） */
  body.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement;
    if (!t) return;
    if (t.dataset.entry) {
      if (t.checked) skip.delete(t.dataset.entry); else skip.add(t.dataset.entry);
      render();
      return;
    }
    if (t.dataset.mode !== undefined) {
      chosen = Number(t.dataset.mode);
      skip = new Set();
      render();
    }
  });
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') closeImportPanel(); };
  window.addEventListener('keydown', onKey);
  closeB.addEventListener('click', () => closeImportPanel());
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeImportPanel(); });

  render();
  openEl = overlay;
  disposeInner = () => window.removeEventListener('keydown', onKey);
  window.dispatchEvent(new CustomEvent('lingkuang-panel', { detail: { id: 'import', open: true } }));
  return () => closeImportPanel();
}
