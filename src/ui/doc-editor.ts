/** 灵框 · 正文档：**Markdown 源码 + 预览**（第一百四十六轮，2026-11-28）
 *
 *  为什么把 tiptap 换下来（`docs/PRODUCT-DECISION-2026-11-28.md` §3 §6）：
 *  文档契约要求「打开再保存，没打字就逐字节不变」。富文本编辑器做不到这件事——它把文件解析成
 *  自己的文档模型再序列化回去，表格、引号、空行、`[[双链]]` 都会被重排（`StarterKit` 里根本没有
 *  表格扩展，236 张表会被摊成段落）。而 `<textarea>` 的 `value` **就是文件里的那段字**，
 *  天然不可能改写：这是唯一能守住契约的编辑面。
 *
 *  代价与取舍：没有所见即所得。所以配一个预览页（markdown-it，`html:false` 不执行原文 HTML），
 *  三种模式「源码 / 并排 / 预览」，选择记在 localStorage。**默认源码**——这一栏宽度只够写，
 *  不够并排；要读排版就按「预览」。
 *
 *  ⚠️ 接口与旧 tiptap 版**完全同形**（setDoc/getDoc/flush/dispose/toggleHeading/insertImage/append），
 *  调用方（`src/ui/codex.ts`）一个字都不用改。
 *  ⚠️ 这里**不做任何规范化**：不 trim、不补末尾换行、不把 CRLF 变 LF。
 */

import MarkdownIt from 'markdown-it';
import { attachWikilinkSuggest, wikilinkPlugin, type WikilinkItem } from './wikilink';

export interface DocEditor {
  setDoc(md: string): void;
  getDoc(): string;
  /** 有改动才交给 onFlush（避免每次失焦都压一个撤销格） */
  flush(): void;
  dispose(): void;
  /** 把光标所在行切成一/二/三级标题（源码里就是加/换 `#` 前缀） */
  toggleHeading(level: 1 | 2 | 3): void;
  /** 在光标处插入图片（`src` 是 vault assets 里的相对路径） */
  insertImage(src: string): void;
  /** 在正文末尾追加一段纯文本（AI 续写用）。写完立刻 flush。 */
  append(text: string): void;
}

type Mode = 'src' | 'split' | 'prev';

const MODE_KEY = 'lingkuang-md-mode';

/** 双链的可选接线（不传 = 这个编辑器里没有 `[[` 提案，预览里的 `[[x]]` 也只是普通文字）。
 *  `wikilinks` 返回**当前世界**的候选（与 `index-build.js` 只连同世界的规矩一致）；
 *  `onWikilink` 是预览里点链接时跳哪去（跳不过去由调用方决定怎么提示）。 */
export interface DocEditorOpts {
  wikilinks?: () => WikilinkItem[];
  onWikilink?: (name: string) => void;
}

function readMode(): Mode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'split' || v === 'prev' || v === 'src') return v;
  } catch { /* localStorage 被禁也不该挡写作 */ }
  return 'src';
}

/** 图片路径进 Markdown：含空格/括号时用 `<...>` 包起来（否则解析会断） */
function mdImage(path: string): string {
  const p = String(path || '').trim();
  return /[\s()<>]/.test(p) ? `![](${`<${p}>`})` : `![](${p})`;
}

export function createDocEditor(el: HTMLElement, onFlush: (md: string) => void, opts: DocEditorOpts = {}): DocEditor {
  /* markdown-it：`html:false` = 原文里的 HTML 原样显示、不执行（库是别人的，别给注入面） */
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: false });
  if (opts.wikilinks) wikilinkPlugin(md as unknown as Parameters<typeof wikilinkPlugin>[0]);
  const ac = new AbortController();
  const { signal } = ac;

  el.classList.add('lkmd');
  el.textContent = '';

  /* ── 工具条：三个模式 ── */
  const bar = document.createElement('div');
  bar.className = 'lkmd-bar';
  const modes: { id: Mode; label: string; hint: string }[] = [
    { id: 'src', label: '源码', hint: '直接写 Markdown 原文 —— 存进去的就是你看到的字，一个符号都不会被改写' },
    { id: 'split', label: '并排', hint: '左边源码、右边预览（这一栏窄，并排会挤）' },
    { id: 'prev', label: '预览', hint: '只看排版，不编辑' },
  ];
  for (const m of modes) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lk-chip lkmd-mode';
    b.dataset.mdMode = m.id;
    b.textContent = m.label;
    b.title = m.hint;
    bar.appendChild(b);
  }
  const hint = document.createElement('span');
  hint.className = 'lkmd-hint';
  hint.textContent = 'Markdown · 失焦保存 · 不改写格式';
  bar.appendChild(hint);

  /* ── 两个面 ── */
  const panes = document.createElement('div');
  panes.className = 'lkmd-panes';
  const src = document.createElement('textarea');
  src.className = 'lkmd-src';
  src.spellcheck = false;
  src.wrap = 'soft';
  src.setAttribute('autocapitalize', 'off');
  src.setAttribute('autocomplete', 'off');
  src.placeholder = '正文…（Markdown：## 小节、- 列表、**粗体**、| 表格 |、[[双链]]、![](图片)）';
  const prev = document.createElement('div');
  prev.className = 'lkmd-prev';
  /* 双链提案：**必须在下面那个 Tab 监听之前挂** —— 提案的 keydown 靠 stopImmediatePropagation
     抢在前面，晚挂的话 Tab 会先被当成"缩进两个空格"。 */
  const detachSuggest = opts.wikilinks ? attachWikilinkSuggest(src, { getItems: opts.wikilinks }) : () => {};
  panes.appendChild(src);
  panes.appendChild(prev);
  el.appendChild(bar);
  el.appendChild(panes);

  let mode: Mode = readMode();
  let last = '';                  /* 上一次交给 onFlush 的内容（判「真的改了没」） */
  let previewTimer = 0;

  function applyMode(m: Mode): void {
    mode = m;
    el.dataset.mdMode = m;
    for (const b of Array.from(bar.querySelectorAll<HTMLElement>('.lkmd-mode'))) {
      b.classList.toggle('is-on', b.dataset.mdMode === m);
    }
    if (m !== 'src') renderPreview();
    if (m !== 'prev') autogrow();
    try { localStorage.setItem(MODE_KEY, m); } catch { /* 记不住就记不住 */ }
  }

  /** 自增高：让整栏只滚外面那一条滚动条（嵌两层滚动条最难用） */
  function autogrow(): void {
    src.style.height = 'auto';
    src.style.height = Math.max(120, src.scrollHeight) + 'px';
  }

  function renderPreview(): void {
    /* 直接拿原文渲染 —— 预览是**派生视图**，永远不回写 */
    prev.innerHTML = md.render(src.value);
    /* 双链：认识的（当前世界里有这条）画成实线，不认识的画成红链 —— 红链的意思是
       "这里提了一个还没建的东西"，正好是下一步该干的活。 */
    const known = new Set((opts.wikilinks?.() ?? []).map((i) => i.name));
    for (const a of Array.from(prev.querySelectorAll<HTMLElement>('a.lk-wikilink'))) {
      a.classList.toggle('is-missing', !known.has(a.dataset.name ?? ''));
    }
    for (const a of Array.from(prev.querySelectorAll('a'))) {
      if (a.classList.contains('lk-wikilink')) continue;   /* 站内跳转，别当外链开新窗口 */
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noreferrer');
    }
  }

  function schedulePreview(): void {
    if (mode === 'src') return;
    if (previewTimer) window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(renderPreview, 120);
  }

  function flush(): void {
    const v = src.value;
    if (v === last) return;      /* 没改就不提交：不压撤销格、不重写文件 */
    last = v;
    /* 顺手把 `defaultValue` 跟上：换条目时 codex 会把整块 `#cx-body` **克隆**成一层退场幽灵
       （`src/ui/codex.ts` 的 pinRowGhost），而克隆体带的是 textarea 的 default value ——
       不同步的话，幽灵里那块正文是空的，切换时看起来像"正文先消失再出现"。 */
    src.defaultValue = v;
    onFlush(v);
  }

  /** 输入：自增高 + 预览（防抖）+ 不算保存（保存仍在失焦） */
  function onInput(): void {
    autogrow();
    schedulePreview();
  }

  /* ── 编辑命令（都作用在「源码」上，然后照常走 flush）── */

  function caretLineRange(): { start: number; end: number } {
    const v = src.value;
    const pos = src.selectionStart ?? 0;
    const start = pos > 0 ? v.lastIndexOf('\n', pos - 1) + 1 : 0;
    const nl = v.indexOf('\n', pos);
    return { start, end: nl < 0 ? v.length : nl };
  }

  function replaceRange(start: number, end: number, text: string, caret: number): void {
    src.value = src.value.slice(0, start) + text + src.value.slice(end);
    src.setSelectionRange(caret, caret);
    src.focus();
    onInput();
    flush();
  }

  /* 监听：用 AbortController 一次性摘干净（dispose 时不留 window 监听） */
  src.addEventListener('input', onInput, { signal });
  src.addEventListener('blur', flush, { signal });
  /* Tab 不挪焦点：在源码框里它应该是缩进（否则写列表时手指会跳到按钮上） */
  src.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const s = src.selectionStart ?? 0;
      const t = src.selectionEnd ?? s;
      replaceRange(s, t, '  ', s + 2);
    }
  }, { signal });
  bar.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.lkmd-mode');
    if (b?.dataset.mdMode) applyMode(b.dataset.mdMode as Mode);
  }, { signal });
  /* 预览里点双链 → 交给调用方跳转（跳不过去他会 say("这条还没建")） */
  prev.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('a.lk-wikilink');
    if (!a) return;
    e.preventDefault();
    const name = a.dataset.name ?? '';
    if (name) opts.onWikilink?.(name);
  }, { signal });

  applyMode(mode);

  return {
    setDoc(mdText: string) {
      const v = mdText ?? '';
      last = v;                    /* 换条目 = 这是新基准，打开不该算改动 */
      src.value = v;
      src.defaultValue = v;        /* 同上：幽灵克隆体要有内容 */
      src.setSelectionRange(0, 0);
      src.scrollTop = 0;
      autogrow();
      if (mode !== 'src') renderPreview();
    },
    getDoc: () => src.value,
    flush,
    dispose() {
      ac.abort();
      detachSuggest();
      if (previewTimer) window.clearTimeout(previewTimer);
      el.textContent = '';
      el.classList.remove('lkmd');
      delete el.dataset.mdMode;
    },
    toggleHeading(level: 1 | 2 | 3) {
      const { start, end } = caretLineRange();
      const line = src.value.slice(start, end);
      const hasIt = new RegExp('^#{' + level + '} ').test(line);
      const body = line.replace(/^#{1,6}\s*/, '');
      const next = hasIt ? body : '#'.repeat(level) + ' ' + body;
      replaceRange(start, end, next, start + next.length);
    },
    insertImage(path: string) {
      const snippet = mdImage(path);
      const s = src.selectionStart ?? src.value.length;
      const t = src.selectionEnd ?? s;
      replaceRange(s, t, snippet, s + snippet.length);
    },
    append(text: string) {
      const add = String(text || '').trim();
      if (!add) return;
      const head = src.value.replace(/\s+$/, '');
      /* 段与段之间留一个空行（Markdown 的段落分隔）；原来用 tiptap 时也是这个观感 */
      src.value = head ? `${head}\n\n${add}\n` : `${add}\n`;
      src.setSelectionRange(src.value.length, src.value.length);
      autogrow();
      if (mode !== 'src') renderPreview();
      flush();                     /* 续写必须立刻落盘：不然点完就关窗，正文只在编辑器里 */
    },
  };
}
