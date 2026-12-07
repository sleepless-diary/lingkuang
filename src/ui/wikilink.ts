/** 灵框 · 双链（`[[条目名]]`）—— 输入提案 + 预览里的可点链接（第一百七十三轮，2026-12-07）
 *
 *  为什么是"提案"而不是"自动补全"：正文是 **textarea + Markdown 源码**（见 `doc-editor.ts`），
 *  不是富文本。所以这里只做两件不改变文件内容的事：
 *    ① 你打 `[[`，在光标下面弹一张候选表（当前世界里的节点标题 / 实体名字），
 *      上下键选、回车或 Tab 插入 —— 插入的字符串就是 `[[名字]]`，之后照样原样落盘。
 *    ② 预览里把 `[[名字]]` 渲染成**可点的链接**；找不到对应条目的画成红链（点了会提示"还没建"）。
 *
 *  ⚠️ 三条纪律：
 *    · 只扫**当前世界**（与 `index-build.js` 的解析规则一致：跨世界不连），否则同一张图里
 *      会出现"名字连上了、图里却断开"的错位。
 *    · 插入时**只替换 `[[` 到光标这一段**；后面要是已经有 `]]` 就顺手吃掉，不留下 `[[名字]]]]`。
 *    · 弹窗是 `position: fixed` 挂在 body 上（不是插进编辑器 DOM）—— 编辑器会整块被克隆成退场幽灵，
 *      弹窗跟着进去会闪。滚动/改尺寸就关掉（位置是靠光标算的，滚完就不准了）。
 */

export interface WikilinkItem { name: string; kind: 'node' | 'entity' }

export interface Trigger { start: number; query: string }

/** 光标前的文字像不像一个没写完的双链。返回 `[[` 的位置与已输入的前缀。 */
export function detectTrigger(text: string, caret: number): Trigger | null {
  if (caret < 2) return null;
  const before = text.slice(0, caret);
  const open = before.lastIndexOf('[[');
  if (open < 0) return null;
  const inner = before.slice(open + 2);
  /* 中间出现过 `]` 或换行 ⇒ 早就不是这条双链了（`[[a]] 后面` 这种） */
  if (/[\]\n]/.test(inner)) return null;
  /* `[[[` 不认（真写三个就是用户的字面意思） */
  if (open > 0 && text[open - 1] === '[') return null;
  return { start: open, query: inner };
}

/** 候选排序：前缀命中 > 包含命中 > 其余（空查询时按"实体在前、再按名字"）。
 *  排序必须是**纯函数**，同输入同输出 —— 不然上下键选中的和回车插入的可能不是同一条。 */
export function rankItems(items: WikilinkItem[], query: string, limit = 8): WikilinkItem[] {
  const q = query.trim().toLowerCase();
  const scored: { it: WikilinkItem; s: number }[] = [];
  for (const it of items) {
    const n = String(it.name || '').toLowerCase();
    if (!n) continue;
    if (!q) scored.push({ it, s: it.kind === 'entity' ? 0 : 1 });
    else if (n.startsWith(q)) scored.push({ it, s: 0 });
    else if (n.includes(q)) scored.push({ it, s: 1 });
  }
  scored.sort((a, b) => a.s - b.s || a.it.name.localeCompare(b.it.name, 'zh'));
  return scored.slice(0, Math.max(1, limit)).map((x) => x.it);
}

/** 把候选塞进正文：替换 `[[` 到光标之间的那段，末尾补 `]]`（后面已有 `]]` 就吃掉）。 */
export function applyPick(text: string, caret: number, start: number, name: string): { text: string; caret: number } {
  const rest = text.slice(caret);
  const tail = rest.startsWith(']]') ? rest.slice(2) : rest;
  const next = text.slice(0, start) + '[[' + name + ']]' + tail;
  return { text: next, caret: start + 2 + name.length + 2 };
}

/* ── 光标在 textarea 里的屏幕坐标（镜像元素法：textarea 自己给不出 caret rect） ── */

const MIRROR_PROPS = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight',
  'textTransform', 'textIndent', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing',
] as const;

function caretPoint(ta: HTMLTextAreaElement, pos: number): { left: number; top: number; height: number } {
  const cs = getComputedStyle(ta);
  const r = ta.getBoundingClientRect();
  const mirror = document.createElement('div');
  mirror.style.position = 'fixed';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.overflow = 'hidden';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.wordWrap = 'break-word';
  mirror.style.top = r.top + 'px';
  mirror.style.left = r.left + 'px';
  mirror.style.width = r.width + 'px';
  mirror.style.height = r.height + 'px';
  for (const p of MIRROR_PROPS) mirror.style[p] = cs[p];
  mirror.textContent = ta.value.slice(0, pos);
  const span = document.createElement('span');
  span.textContent = '\u200b';
  mirror.appendChild(span);
  document.body.appendChild(mirror);
  mirror.scrollTop = ta.scrollTop;
  const sr = span.getBoundingClientRect();
  const out = {
    left: sr.left,
    top: sr.top,
    height: sr.height || parseFloat(cs.lineHeight) || 16,
  };
  mirror.remove();
  return out;
}

/* ── 提案弹窗 ── */

export interface SuggestOpts {
  /** 候选来源（每次打开时取一次 —— 刚新建的条目也能立刻搜到） */
  getItems: () => WikilinkItem[];
  /** 选中之后（给外部记一笔 / 不关心就不传） */
  onPick?: (name: string) => void;
}

/** 给一个 textarea 挂上 `[[` 提案。返回清理函数（**必须**在编辑器销毁时调用）。 */
export function attachWikilinkSuggest(ta: HTMLTextAreaElement, opts: SuggestOpts): () => void {
  let pop: HTMLElement | null = null;
  let items: WikilinkItem[] = [];
  let active = 0;
  let open = false;
  let trigger: Trigger | null = null;

  const ensurePop = (): HTMLElement => {
    if (pop) return pop;
    pop = document.createElement('div');
    pop.className = 'lk-wlsug';
    pop.hidden = true;
    /* mousedown 一律拦掉：否则点候选时 textarea 先失焦，弹窗在 click 之前就被关了 */
    pop.addEventListener('mousedown', (e) => { e.preventDefault(); });
    pop.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (row) pick(Number(row.dataset.i));
    });
    document.body.appendChild(pop);
    return pop;
  };

  function close(): void {
    if (!open) return;
    open = false;
    trigger = null;
    if (pop) pop.hidden = true;
  }

  function paint(): void {
    const el = ensurePop();
    el.textContent = '';
    items.forEach((it, i) => {
      const row = document.createElement('div');
      row.className = 'lk-wlsug__row' + (i === active ? ' is-on' : '');
      row.dataset.i = String(i);
      const nm = document.createElement('span');
      nm.className = 'lk-wlsug__name';
      nm.textContent = it.name;
      const kd = document.createElement('span');
      kd.className = 'lk-wlsug__kind';
      kd.textContent = it.kind === 'entity' ? '设定' : '事件';
      row.appendChild(nm);
      row.appendChild(kd);
      el.appendChild(row);
    });
  }

  function place(): void {
    if (!pop) return;
    const at = caretPoint(ta, ta.selectionStart ?? 0);
    pop.style.left = Math.max(8, Math.min(at.left, window.innerWidth - 228)) + 'px';
    pop.style.top = at.top + at.height + 4 + 'px';
    const h = pop.offsetHeight;
    if (at.top + at.height + 4 + h > window.innerHeight - 8) {
      pop.style.top = Math.max(8, at.top - h - 6) + 'px';
    }
  }

  function refresh(): void {
    const t = detectTrigger(ta.value, ta.selectionStart ?? 0);
    if (!t) { close(); return; }
    trigger = t;
    const all = rankItems(opts.getItems(), t.query);
    if (!all.length) { close(); return; }
    items = all;
    active = 0;
    open = true;
    paint();
    const el = ensurePop();
    el.hidden = false;
    place();
  }

  function pick(i: number): void {
    if (!trigger || !items[i]) return;
    const caret = ta.selectionStart ?? 0;
    const r = applyPick(ta.value, caret, trigger.start, items[i].name);
    ta.value = r.text;
    ta.setSelectionRange(r.caret, r.caret);
    const name = items[i].name;
    close();
    ta.focus();
    /* 走一遍 input：自增高 / 预览 / 草稿判脏都靠它，直接改 value 不发事件会让它们全部失联 */
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    opts.onPick?.(name);
  }

  const onInput = (): void => { refresh(); };
  const onClick = (): void => { refresh(); };
  const onBlur = (): void => { close(); };
  const onScroll = (): void => { close(); };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      paint();
      place();
      const on = pop?.querySelector<HTMLElement>('.lk-wlsug__row.is-on');
      on?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
      pick(active);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  };

  ta.addEventListener('input', onInput);
  ta.addEventListener('click', onClick);
  ta.addEventListener('blur', onBlur);
  ta.addEventListener('keydown', onKeyDown);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);

  return () => {
    ta.removeEventListener('input', onInput);
    ta.removeEventListener('click', onClick);
    ta.removeEventListener('blur', onBlur);
    ta.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    pop?.remove();
    pop = null;
    open = false;
  };
}

/* ── markdown-it：把 `[[名字]]` 认成链接 ── */

interface MdInlineState { src: string; pos: number; push: (type: string, tag: string, nesting: number) => any }
interface MdLike {
  inline: { ruler: { before: (before: string, name: string, fn: any) => void } };
  renderer: { rules: Record<string, any> };
  utils: { escapeHtml: (s: string) => string };
}

/** 预览用：`[[名字]]` / `[[名字|显示文字]]` → `<a class="lk-wikilink" data-name="…">`。
 *  只认单行、不认嵌套；行内代码与围栏代码块里不会进来（markdown-it 自己先切掉了）。 */
export function wikilinkPlugin(md: MdLike): void {
  md.inline.ruler.before('link', 'wikilink', (state: MdInlineState, silent: boolean) => {
    const s = state.src;
    const start = state.pos;
    if (s.charCodeAt(start) !== 0x5B || s.charCodeAt(start + 1) !== 0x5B) return false;
    let i = start + 2;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c === 0x0A) return false;                       /* 不跨行 */
      if (c === 0x5B) return false;                       /* 内层 `[` 不认 */
      if (c === 0x5D && s.charCodeAt(i + 1) === 0x5D) break;   /* `]]` */
      i++;
    }
    if (i >= s.length) return false;
    const raw = s.slice(start + 2, i);
    if (!raw.trim()) return false;
    if (!silent) {
      const bar = raw.indexOf('|');
      const name = (bar === -1 ? raw : raw.slice(0, bar)).trim();
      const label = (bar === -1 ? raw : raw.slice(bar + 1)).trim() || name;
      const tok = state.push('wikilink', '', 0);
      tok.content = name;
      tok.meta = { label };
    }
    state.pos = i + 2;
    return true;
  });

  md.renderer.rules.wikilink = (tokens: any[], idx: number): string => {
    const t = tokens[idx];
    const esc = md.utils.escapeHtml;
    const label = (t.meta && t.meta.label) || t.content;
    return `<a href="#" class="lk-wikilink" data-name="${esc(t.content)}">${esc(label)}</a>`;
  };
}
