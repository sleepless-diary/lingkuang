/** 灵框 · 文档契约（frontmatter 可编辑 / 正文不透明）—— 主进程与守卫共用的唯一实现
 *
 *  第一百四十八轮（2026-11-28）从 `tools/roundtrip/doc-io.cjs` 提上来，成了**应用本体**的一部分：
 *  写盘不再是「把对象重新序列化一遍、整文件覆盖」，而是**对着磁盘上那份文件改**：
 *
 *    ① frontmatter 按块认：没改的块**原样拼回**（含 BOM / CRLF / 4 空格缩进列表 / 引号键 / 空行）。
 *    ② 正文是**不透明字节**：只有 `#描述：` / `#正文：` / `#演变：` 这几段会被改，别的字一个不动
 *       （用户自己加的小节、说明、表格都活着）。
 *    ③ **没变就不写**：`apply*Md()` 返回的字符串与原文相同 ⇒ 调用方跳过 `writeFileSync`，
 *       mtime 不抖、vault watcher 不会自激。
 *    ④ 不属于灵框的 frontmatter 键（`tags` / `aliases` / `cssclasses` / `publish`）**永不删**。
 *
 *  为什么这件事值得单独一个模块：`docs/PRODUCT-DECISION-2026-11-28.md` §3 定的定位是
 *  「唯一源 = 一个文件夹的 `.md`」。只要灵框还会把用户的文件重排一遍，这个定位就是假的。
 *
 *  ⚠️ 改这里的序列化规则 = 改所有用户的文件格式。改之前先看 `tools/roundtrip/` 的两个守卫。
 */

'use strict';

const BOM = '\ufeff';

/* ══ 行与文本 ══════════════════════════════════════════════════════════ */

function splitLinesKeepEol(s) {
  const out = [];
  const re = /\r\n|\n|\r/g;
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    out.push(s.slice(last, m.index + m[0].length));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
const stripEol = (line) => line.replace(/(\r\n|\n|\r)$/, '');
const eolOf = (line) => { const m = /(\r\n|\n|\r)$/.exec(line); return m ? m[1] : ''; };
function detectEol(s) {
  const m = s.match(/\r\n|\n|\r/);
  return m ? m[0] : '\n';
}

/* ══ frontmatter：块模型 ═══════════════════════════════════════════════ */

/** 第一个「不在引号里」的冒号位置（`"身高(cm)": 170` 要跳过引号内那个） */
function findSep(s) {
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') inQ = !inQ;
    else if (c === ':' && !inQ) return i;
  }
  return -1;
}

function isKeyLine(bare) {
  const sep = findSep(bare);
  if (sep <= 0) return false;
  const head = bare.slice(0, sep);
  return /^(?:"(?:[^"\\]|\\.)*"|[^\s#\-][^:]*?)[ \t]*$/.test(head);
}

function unquoteKey(k) {
  const s = String(k).trim();
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s;
}

/** frontmatter 值字符串 → JS 值（数值 / 布尔 / 数组 / 引号串 / 裸串） */
function parseValue(str) {
  const s = String(str).trim();
  if (s === 'true' || s === 'false') return s === 'true';
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(/[,，]\s*/).map((x) => parseValue(x));
  }
  if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/\\"/g, '"');
  return s;
}

/** JS 值 → frontmatter 值字符串（**写**侧唯一入口）。
 *  ⚠️ 这段是从 `main.js` 原样搬过来的（第一百四十八轮）：**字节级保持原行为** ——
 *  老库里的字段写出来必须还是老样子，否则「换个实现」就会让全库文件变脏。 */
function fmtProp(v) {
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return '[' + v.map((x) => fmtProp(typeof x === 'string' ? x : String(x))).join(', ') + ']';
  /* 字符串：含特殊字符（冒号/井号/引号/方括号）或需要定义时加双引号；日期 YYYY-MM-DD 原样（Obsidian 当 date） */
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) || /^[\w\u4e00-\u9fa5.\-/ ]*$/.test(s) && s !== '' && !s.includes(':')) return s;
  return '"' + s.replace(/"/g, '\\"') + '"';
}

/** frontmatter 键：含冒号 / 首尾空白 / 空键时加引号（与 parseKey 对称） */
function fmtKey(k) {
  const s = String(k);
  return s === '' || /:/.test(s) || s !== s.trim() ? '"' + s.replace(/"/g, '\\"') + '"' : s;
}

/** frontmatter 键 → 原键名（与 fmtKey 对称）。非贪婪 `(.+?)`：值里的冒号不能被吃进键 */
function parseKey(s) {
  const k = String(s).trim();
  return k.startsWith('"') && k.endsWith('"') ? k.slice(1, -1).replace(/\\"/g, '"') : k;
}

/** 解析 .md 的 YAML frontmatter → { fm, rest }（节点与实体共用）
 *  键的解析：先试「带引号的键」再退回非贪婪裸键 —— 顺序不能反。 */
function parseFm(text) {
  const fm = {};
  let rest = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (rest.startsWith('---')) {
    const end = rest.indexOf('\n---', 3);
    if (end !== -1) {
      rest.slice(3, end).split('\n').forEach((line) => {
        const m = line.match(/^("(?:[^"\\]|\\.)*")\s*:\s*(.*)$/) || line.match(/^(.+?):\s*(.*)$/);
        if (m) fm[parseKey(m[1])] = m[2].trim();
      });
      rest = rest.slice(end + 4);
    }
  }
  return { fm, rest };
}

/* ══ 文档（frontmatter + 正文） ═══════════════════════════════════════ */

/** frontmatter 的行 → 块。一块 = 一个 `键:` 行 + 它的缩进续行（多行列表）；
 *  其余（空行、注释、其它）各自成 raw-only 块 —— 目的是「拼回去一字不差」。 */
function parseBlocks(lines) {
  const blocks = [];
  let cur = null;
  for (const line of lines) {
    const bare = stripEol(line);
    if (isKeyLine(bare)) {
      const sep = findSep(bare);
      const keyRaw = bare.slice(0, sep).replace(/[ \t]+$/, '');
      cur = {
        key: unquoteKey(keyRaw),
        keyRaw,
        value: bare.slice(sep + 1).replace(/^[ \t]/, ''),
        raw: line,
        dirty: false,
      };
      blocks.push(cur);
    } else if (cur && bare !== '' && /^\s/.test(bare)) {
      cur.raw += line;            /* 缩进续行：多行列表 / 多行字符串，归上一块 */
    } else {
      cur = null;
      blocks.push({ key: null, raw: line, dirty: false });
    }
  }
  return blocks;
}

/** 文本 → 文档。没有 frontmatter 时 `fm === false`，body 就是全文。 */
function parseDoc(text) {
  const src = String(text ?? '');
  const bom = src.startsWith(BOM) ? BOM : '';
  const rest = src.slice(bom.length);
  const eol = detectEol(rest);

  const open = /^---[ \t]*(\r\n|\n|\r)/.exec(rest);
  if (!open) return { raw: src, bom, eol, fm: false, body: rest };

  const after = rest.slice(open[0].length);
  const lines = splitLinesKeepEol(after);
  let closeIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^---[ \t]*(\r\n|\n|\r)$/.test(lines[i])) { closeIdx = i; break; }
  }
  if (closeIdx < 0) return { raw: src, bom, eol, fm: false, body: rest };

  return {
    raw: src,
    bom,
    eol,
    fm: true,
    openRaw: open[0],
    closeRaw: lines[closeIdx],
    blocks: parseBlocks(lines.slice(0, closeIdx)),
    body: lines.slice(closeIdx + 1).join(''),
  };
}

function serializeBlock(b, eol) {
  const listStyle = /(^|[\r\n])([ \t]+)- /.exec(b.raw);
  if (listStyle && Array.isArray(b.value)) {
    const indent = listStyle[2];
    return `${b.keyRaw}:${eol}` + b.value.map((v) => `${indent}- ${fmtProp(v)}${eol}`).join('');
  }
  return `${b.keyRaw}: ${fmtProp(b.value)}${eol}`;
}

/** 文档 → 文本。**永远重新拼接**（不是返回原文）—— 身份往返就靠这条被真测到。 */
function renderDoc(doc) {
  if (!doc.fm) return doc.bom + doc.body;
  if (doc.invented && doc.blocks.length === 0) return doc.bom + doc.body;
  const fm = doc.blocks.map((b) => (b.dirty ? serializeBlock(b, doc.eol) : b.raw)).join('');
  return doc.bom + doc.openRaw + fm + doc.closeRaw + doc.body;
}

function getField(doc, key) {
  const b = doc.blocks ? doc.blocks.find((x) => x.key === key) : undefined;
  if (!b) return undefined;
  if (/(^|[\r\n])[ \t]+- /.test(b.raw)) {
    const items = [];
    for (const line of b.raw.split(/\r\n|\n|\r/)) {
      const m = /^[ \t]+-\s*(.*)$/.exec(line);
      if (m) items.push(parseValue(m[1]));
    }
    return items;
  }
  return parseValue(b.value);
}

function ensureFm(doc) {
  if (doc.fm) return;
  doc.fm = true;
  doc.invented = true;
  doc.openRaw = `---${doc.eol}`;
  doc.closeRaw = `---${doc.eol}`;
  doc.blocks = [];
}

/** 设置一个键（JS 值）。值未变 ⇒ 不标脏（写回仍是原文）。 */
function setField(doc, key, value) {
  ensureFm(doc);
  const b = doc.blocks.find((x) => x.key === key);
  if (b) {
    if (JSON.stringify(getField(doc, key)) !== JSON.stringify(value)) { b.value = value; b.dirty = true; }
    return doc;
  }
  doc.blocks.push({ key, keyRaw: fmtKey(key), value, raw: '', dirty: true });
  return doc;
}

/** 设置一个键（入参是**已经序列化好的**值文本，如 `312-07-15` 这种不该被加引号的日期）。
 *
 *  ⚠️ 落盘前 `serializeBlock` 还会再 `fmtProp()` 一次 —— 所以这里必须**先解析回值**再存，
 *  不能把原文直接塞进 `b.value`：否则二次转义，空串变成 `"\"\""`、`[a, b]` 变成 `"[a, b]"`。
 *  第一百六十一轮实测到的两个症状都由这条引起：
 *    · 新建节点时模板字段全空 ⇒ 文件里是 `地点: "\"\""`（值成了两个字面引号）；
 *    · 节点的 `causes: [id]` 被写成字符串 `"[id]"` ⇒ 回扫时 `Array.isArray` 不成立、因果箭头全没了。
 *  对"已经合法的文本"（`fmtProp` 的产物）这一步是恒等变换，不会改变任何现有文件的写法。 */
function setFieldRaw(doc, key, raw) {
  ensureFm(doc);
  const text = String(raw ?? '');
  const value = parseValue(text);
  const b = doc.blocks.find((x) => x.key === key);
  if (b) {
    if (fmtProp(b.value) !== text.trim()) { b.value = value; b.dirty = true; }
    return doc;
  }
  doc.blocks.push({ key, keyRaw: fmtKey(key), value, raw: '', dirty: true });
  return doc;
}

function deleteField(doc, key) {
  if (!doc.blocks) return false;
  const i = doc.blocks.findIndex((x) => x.key === key);
  if (i < 0) return false;
  doc.blocks.splice(i, 1);
  return true;
}

/* ══ 正文里的 `#标签：` 段 ═══════════════════════════════════════════
 *  灵框自己管理的段落只有三样：`#描述：`、`#正文：`、`#演变：`。
 *  段的边界 = 下一个「标记形状」的行（`#标签：` 独占一行）。别的一律不碰。 */

function sectionMarker(tag) {
  const t = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^#{1,6}[ \\t]*' + t + '[ \\t]*[：:][ \\t]*$');
}
const ANY_MARKER = /^#{1,6}[ \t]*[^\s#：:]{1,16}[ \t]*[：:][ \t]*$/;

/** 取某段的正文（标记行与下一标记之间的内容，去掉尾部空行）。没有这一段返回 null。 */
function getSection(doc, tag) {
  const lines = splitLinesKeepEol(doc.body);
  const re = sectionMarker(tag);
  const m = lines.findIndex((l) => re.test(stripEol(l)));
  if (m < 0) return null;
  let end = lines.length;
  for (let i = m + 1; i < lines.length; i++) if (ANY_MARKER.test(stripEol(lines[i]))) { end = i; break; }
  const body = lines.slice(m + 1, end).map(stripEol).join('\n').replace(/\s+$/, '');
  return body;
}

/** 写某一段。`content === null` = 删掉这一段（连标记行）。
 *  `keep` = 原样不动（解析失败的历史段等）。返回是否真的改了。 */
function setSection(doc, tag, content, opts) {
  if (opts && opts.keep) return false;
  const lines = splitLinesKeepEol(doc.body);
  const re = sectionMarker(tag);
  const m = lines.findIndex((l) => re.test(stripEol(l)));
  const text = content === null || content === undefined ? '' : String(content);
  const want = text.replace(/\s+$/, '');

  if (m < 0) {
    if (!want) return false;                       /* 本来就没有、也不需要 → 什么都不做 */
    let end = lines.length;
    for (let i = 0; i < lines.length; i++) if (ANY_MARKER.test(stripEol(lines[i]))) { end = i; break; }
    void end;
    /* 追加到正文末尾（前面补一个空行分隔，文件末尾没有换行的先补一个） */
    const tail = lines.length ? lines[lines.length - 1] : '';
    if (lines.length && !eolOf(tail)) lines[lines.length - 1] = tail + doc.eol;
    const block = `#${tag}：${doc.eol}${want}${doc.eol}${doc.eol}`;
    doc.body = lines.map((l) => l).join('') + block;
    return true;
  }

  /* 已有的段：把「标记行之后 → 下一个标记之前」整段换掉 */
  let end = lines.length;
  for (let i = m + 1; i < lines.length; i++) if (ANY_MARKER.test(stripEol(lines[i]))) { end = i; break; }
  const now = lines.slice(m + 1, end).map(stripEol).join('\n').replace(/\s+$/, '');
  if (now === want) return false;                  /* 内容一样 → 一个字节都不动 */

  if (!want) {
    /* 连标记行一起删（顺带吃掉它后面的那个空行，别留空洞） */
    let del = end;
    if (del < lines.length && stripEol(lines[end]) === '') del = end + 1;
    lines.splice(m, del - m);
    if (m > 0 && stripEol(lines[m - 1]) === '' && (m >= lines.length || stripEol(lines[m]) === '')) lines.splice(m - 1, 1);
  } else {
    const inset = [`#${tag}：${doc.eol}`, ...want.split('\n').map((l) => l + doc.eol)];
    if (end < lines.length) inset.push(doc.eol);   /* 后面还有段：补一个空行分隔 */
    lines.splice(m, end - m, ...inset);
  }
  doc.body = lines.join('');
  return true;
}

/* ══ 节点 / 实体：把「对象」合进「磁盘上那份文本」 ══════════════════════ */

/** 不属于灵框、但用户会在 Obsidian 里写/插件会写的键 —— **永不删**（删了就是数据损失） */
const PRESERVE_KEYS = new Set(['tags', 'aliases', 'aliase', 'cssclasses', 'publish', 'created', 'updated']);

/** 年 / 月 / 日 ↔ 存储字符串 `312` / `312-07` / `312-07-15 13:30:05`（有才写） */
function yearToDateStr(n) {
  const year = n && n.year;
  if (year === undefined || year === null || Number.isNaN(+year)) return '';
  const yr = Math.floor(+year + 1e-9);
  const pad = (x) => String(Math.abs(x)).padStart(2, '0');
  const sign = yr < 0 ? '-' : '';
  let s = `${sign}${Math.abs(yr)}`;
  const hasMonth = n.month !== undefined && n.month !== null;
  const hasDay = n.day !== undefined && n.day !== null;
  if (hasMonth || hasDay) {
    s += `-${pad(hasMonth ? n.month : 1)}`;
    if (hasDay) s += `-${pad(n.day)}`;
  }
  if (n.hour !== undefined && n.hour !== null) {
    let t = pad(n.hour);
    if (n.minute !== undefined && n.minute !== null) {
      t += ':' + pad(n.minute);
      if (n.second !== undefined && n.second !== null) t += ':' + pad(n.second);
    }
    s += ' ' + t;
  }
  return s;
}

/** frontmatter 键：写 desired 里有的、删 desired 里没有的（PRESERVE_KEYS 与 fixed 不动）。
 *  `keepUnknown` = **不删**灵框没见过的键 —— 给"不是灵框拥有的文件"用（索引行指过去的那个笔记：
 *  它的 frontmatter 是用户自己写的，删一个键就是数据损失）。 */
function mergeKeys(doc, desired, fixed, keepUnknown) {
  ensureFm(doc);
  const seen = new Set();
  for (const [key, raw] of desired) {
    /* `tags` / `aliases` 这类是 **Obsidian 的地盘**：不写也不删。
       （写的话一定会把 `tags:` 下面 4 空格缩进的列表压成 `[a, b]` 一行 —— 那就等于替用户改格式。） */
    if (PRESERVE_KEYS.has(key)) { seen.add(key); continue; }
    setFieldRaw(doc, key, raw);
    seen.add(key);
  }
  if (keepUnknown) return;
  for (const b of [...doc.blocks]) {
    if (!b.key) continue;
    if (seen.has(b.key) || fixed.has(b.key) || PRESERVE_KEYS.has(b.key)) continue;
    /* 灵框自己写过的字段（实体 properties / 节点 properties）删掉就该消失；见文件头 ④ 的边界 */
    deleteField(doc, b.key);
  }
}

/* ⚠️ `kind` **故意不在** fixed 里：种类由"所在文件夹"承载，frontmatter 里那条旧 `kind:` 要
   被合并顺手删掉（这正是原来 `cleanupStaleVaultFiles` 里 `stripKind` 干的事，现在免费了）。 */
const NODE_FIXED = new Set(['id', 'title', 'year', 'precision', 'type', 'causes', 'origin']);
const ENTITY_FIXED = new Set(['id', 'name', 'type']);

/**
 * 节点 → 文本（全量从零构造 / 或合进 `existing`）。
 * `existing` 为空串 = 新建文件。`opts.keepUnknown` = 不删灵框没见过的 frontmatter 键
 * （写进"索引行指向的那个笔记"时用 —— 那份文件不是灵框拥有的）。
 */
function applyNodeMd(existing, n, opts) {
  const doc = parseDoc(existing || '');
  const desired = new Map();
  if (n.id !== undefined && n.id !== null && n.id !== '') desired.set('id', String(n.id));
  if (n.title !== undefined && n.title !== null) desired.set('title', String(n.title));
  const y = yearToDateStr(n);
  if (y) desired.set('year', y);
  if (n.precision) desired.set('precision', String(n.precision));
  if (n.type) desired.set('type', String(n.type));
  if (Array.isArray(n.causes) && n.causes.length) desired.set('causes', `[${n.causes.join(', ')}]`);
  /* COW 副本的来源节点 id（只在"从父线继承后改过"的副本上有；普通节点不写这个键） */
  if (n.origin) desired.set('origin', String(n.origin));
  const props = n.properties || {};
  for (const k of Object.keys(props)) {
    const v = props[k];
    if (v === undefined || v === null) continue;
    if (NODE_FIXED.has(k)) continue;
    desired.set(k, fmtProp(v));
  }
  mergeKeys(doc, desired, NODE_FIXED, !!(opts && opts.keepUnknown));

  setSection(doc, '描述', (n.desc ?? '') === '' ? null : String(n.desc).trim());
  setSection(doc, '正文', (n.doc ?? '') === '' ? null : String(n.doc).trim());
  return renderDoc(doc);
}

/** 演变的正文块（不含标记行）。解析失败时返回 null 并由调用方 `keep`。 */
function framesBody(e) {
  if (e._framesBroken && typeof e._framesRaw === 'string' && e._framesRaw) return null;
  const frames = e.frames;
  if (!Array.isArray(frames) || !frames.length) return '';
  return '每帧只记与上一帧的区别（叠加在上面 frontmatter 的初稿上）；锚点是时间线上的事件节点。\n\n' +
    '```json\n' + JSON.stringify(frames, null, 2) + '\n```';
}

/** 实体 → 文本（全量 / 合并）。`opts.keepUnknown` = 不删灵框没见过的 frontmatter 键
 *  （写进"导入进来的笔记"时用 —— 那份文件是作者自己的）。 */
function applyEntityMd(existing, e, typeName, opts) {
  const doc = parseDoc(existing || '');
  const desired = new Map();
  if (e.id !== undefined && e.id !== null && e.id !== '') desired.set('id', String(e.id));
  if (e.name !== undefined && e.name !== null) desired.set('name', String(e.name));
  const type = typeName || e.type;
  if (type) desired.set('type', String(type));
  const props = e.properties || {};
  for (const k of Object.keys(props)) {
    const v = props[k];
    if (v === undefined || v === null) continue;
    if (ENTITY_FIXED.has(k)) continue;
    desired.set(k, fmtProp(v));
  }
  mergeKeys(doc, desired, ENTITY_FIXED, !!(opts && opts.keepUnknown));

  setSection(doc, '正文', (e.doc ?? '') === '' ? null : String(e.doc).trim());
  const fb = framesBody(e);
  setSection(doc, '演变', fb === '' ? null : fb, { keep: fb === null });
  return renderDoc(doc);
}

/** 整段正文替换（保留 frontmatter 与末尾换行习惯）。内容没变就返回原文。
 *  给「还不是灵框格式的笔记」用：它们没有 `#正文：` 段，整段正文就是 doc，
 *  写回去也只能整段替换 —— 否则会在原文上面再长出一份 `#正文：` 副本。 */
function replaceWholeBody(prev, doc) {
  const d = parseDoc(prev);
  const want = String(doc ?? '');
  if (d.body.replace(/\s+$/, '') === want.replace(/\s+$/, '')) return prev;
  const tail = /(\r\n|\n|\r)$/.test(d.body) ? d.eol : '';
  d.body = want + tail;
  return renderDoc(d);
}

/** 把正文里 `- 键：值` 那几行按 `properties` 改写（**只动命中的那一段**，其余字节一个不动）。
 *
 *  这是「导入来的笔记」的字段写回：用户的写法是 `- 种族：普兽`，我们就改冒号后面那截。
 *  ⚠️ 一行里可以用 `|` 串多个字段（用户的 `- 身高：154cm | 性别：女`）—— 按段匹配，别整行替换，
 *  否则改「性别」会把「身高」一起抹掉。 */
function withBodyFields(bodyText, props) {
  const p = props || {};
  const src = String(bodyText ?? '');
  const lines = splitLinesKeepEol(src);
  const has = (k) => Object.prototype.hasOwnProperty.call(p, k);
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const bare = stripEol(lines[i]);
    const m = /^(\s*[-*]\s+)(.*)$/.exec(bare);
    if (!m) continue;
    const segs = m[2].split('|');
    let touched = false;
    const next = segs.map((seg) => {
      const sm = /^(\s*)([^：:\n]{1,24})([：:]\s*)(.*?)(\s*)$/.exec(seg);
      if (!sm) return seg;
      const key = sm[2].trim();
      if (!has(key)) return seg;
      const want = String(p[key] ?? '');
      if (sm[4] === want) return seg;
      touched = true;
      return `${sm[1]}${sm[2]}${sm[3]}${want}${sm[5]}`;
    });
    if (!touched) continue;
    lines[i] = m[1] + next.join('|') + (eolOf(lines[i]) || '');
    changed = true;
  }
  return changed ? lines.join('') : src;
}

/** 往「导入来的笔记」写正文 / 字段：有 `#正文：` 段就只动那一段，没有就整段替换。
 *  `keepUnknown` 全程打开 —— 那份文件的 frontmatter 是作者自己的。 */
function applyImportedEntity(prev, e) {
  if (/^#{1,6}[ \t]*正文[ \t]*[：:][ \t]*$/m.test(prev)) {
    return applyEntityMd(prev, { doc: e.doc, properties: e.properties, desc: e.desc }, undefined, { keepUnknown: true });
  }
  /* 没有 `#正文：` 段的笔记：字段行就地改写，再整段替换正文 */
  return replaceWholeBody(prev, withBodyFields(e.doc, e.properties));
}

/* ══ 只读：正文里「人写的那套结构」（导入用） ═══════════════════════════ */

/** 一行「字段」：`- 种族：普兽` / `* 身高：154cm | 性别：女`（`|` 分隔的拆成多条） */
function bodyFields(body) {
  const out = [];
  const re = /^[-*]\s+([^：:\n]{1,24})[：:]\s*(.*)$/;
  for (const line of String(body).split(/\r\n|\n|\r/)) {
    const m = re.exec(line);
    if (!m) continue;
    const raw = m[2].trim();
    const parts = raw.split(/\s*\|\s*/).filter(Boolean);
    if (parts.length > 1) {
      const sub = [];
      let ok = true;
      for (const p of parts) {
        const mm = /^([^：:\n]{1,24})[：:]\s*(.*)$/.exec(p);
        if (!mm) { ok = false; break; }
        sub.push({ key: mm[1].trim(), value: mm[2].trim() });
      }
      if (ok) { for (const s of sub) out.push(s); continue; }
    }
    out.push({ key: m[1].trim(), value: raw });
  }
  return out;
}

function statsOf(text) {
  const doc = parseDoc(text);
  const body = doc.body;
  return {
    hasFm: !!doc.fm,
    fmKeys: (doc.blocks || []).filter((b) => b.key).map((b) => b.key),
    bodyFields: bodyFields(body).length,
    links: (body.match(/\[\[[^\]]+\]\]/g) || []).length,
    tables: (body.match(/(^|\n)\|\s*-{2,}/g) || []).length,
    headings: (body.match(/(^|\n)#{1,3} /g) || []).length,
  };
}

module.exports = {
  /* 文本与 frontmatter */
  splitLinesKeepEol, detectEol, parseValue, fmtProp, fmtKey, parseKey, parseFm,
  /* 文档 */
  parseDoc, renderDoc, getField, setField, setFieldRaw, deleteField,
  /* 段落 */
  getSection, setSection,
  /* 合并（写盘唯一入口） */
  applyNodeMd, applyEntityMd, applyImportedEntity, replaceWholeBody, withBodyFields, yearToDateStr, framesBody,
  /* 只读 */
  bodyFields, statsOf, PRESERVE_KEYS,
};
