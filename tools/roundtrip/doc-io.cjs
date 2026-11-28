/** 灵框 · 文档契约的参考实现（2026-11-28，见 docs/PRODUCT-DECISION-2026-11-28.md §3 §6）
 *
 *  这个文件只做一件事：**保住原文**。
 *
 *  契约（三条，写到文档里就得守）：
 *    ① frontmatter 是结构化可编辑区，正文是**不透明字节**——灵框不改正文（正文归作者/编辑器）。
 *    ② 没动过的行，写回时必须**逐字节**与原文一致（含 BOM、CRLF/LF、缩进、引号、空行、
 *       Obsidian 那种「`tags:` 下面 4 空格缩进列表」的写法）。
 *    ③ 改一个键 = 只改那一块（列表块改它自己的 `- 值` 行），其余行原样。
 *
 *  为什么用「块 + 原文切片」而不是「解析成对象再序列化」：
 *  后者必然要把 YAML 重新格式化一遍，于是 `tags:\n    - 人物` 会变成 `tags: [人物]`、
 *  没引号的会加引号、CRLF 会变 LF —— 用户只是打开看了一眼，文件就脏了。
 *  这里每块都留着它的 raw，没标 dirty 就原样拼回去，脏了才序列化自己那一块。
 *
 *  ⚠️ 这是参考实现（纯 CJS，node 直接跑），接进 `src/` 时照抄语义，别改口径。
 */

'use strict';

const BOM = '\ufeff';

/* ── 基础 ── */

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

function stripEol(line) {
  return line.replace(/(\r\n|\n|\r)$/, '');
}

function detectEol(s) {
  const m = s.match(/\r\n|\n|\r/);
  return m ? m[0] : '\n';
}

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
  if (findSep(bare) <= 0) return false;
  /* 键可以是裸词或双引号串；以空白/`#`/`-` 开头的行不是键（多行列表项、注释） */
  const head = bare.slice(0, findSep(bare));
  return /^(?:"(?:[^"\\]|\\.)*"|[^\s#\-][^:]*?)[ \t]*$/.test(head);
}

function unquoteKey(k) {
  const s = k.trim();
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s;
}

/* ── 值：读 ── */

/** frontmatter 值字符串 → JS 值（与 main.js 的 parseProp 同口径：数值/布尔/数组/引号串/裸串） */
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

/* ── 值：写 ── */

/** JS 值 → frontmatter 值字符串（只在「真的改了这个键」时才会用到） */
function serValue(v) {
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return '[' + v.map((x) => serValue(x)).join(', ') + ']';
  const s = String(v ?? '');
  /* 裸串只在「读回来还是同一个值」时才不加引号：含冒号/井号/方括号/引号、
     首尾空白、像数字或布尔、空串 —— 一律加引号 */
  const safe = s !== '' && !/^[\s]|[\s]$/.test(s) && !/[:#\[\]"'{}]/.test(s)
    && !/^-?\d+(\.\d+)?$/.test(s) && s !== 'true' && s !== 'false';
  return safe ? s : '"' + s.replace(/"/g, '\\"') + '"';
}

function quoteKey(k) {
  const s = String(k);
  return s === '' || /:/.test(s) || s !== s.trim() ? '"' + s.replace(/"/g, '\\"') + '"' : s;
}

/* ── 解析 ── */

/** frontmatter 的行 → 块。一块 = 一个 `键:` 行 + 它的缩进续行（多行列表）；
 *  其余（空行、注释、其它）各自成一块 raw-only —— 目的是「拼回去一字不差」。 */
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

/**
 * 文本 → 文档。没有 frontmatter 时 `fm === false`，body 就是全文（照样能一字不差写回）。
 * 返回对象里 `raw` 留着原文，供调用方核对；写回一律走 renderDoc()。
 */
function parseDoc(text) {
  const src = String(text);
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

  const fmLines = lines.slice(0, closeIdx);
  return {
    raw: src,
    bom,
    eol,
    fm: true,
    openRaw: open[0],
    closeRaw: lines[closeIdx],
    blocks: parseBlocks(fmLines),
    body: lines.slice(closeIdx + 1).join(''),
  };
}

/* ── 写回 ── */

function serializeBlock(b, eol) {
  /* 多行列表块（`tags:` 下面 4 空格 `- 人物`）：保持原缩进与原样式 */
  const listStyle = /(^|[\r\n])([ \t]+)- /.exec(b.raw);
  if (listStyle && Array.isArray(b.value)) {
    const indent = listStyle[2];
    return `${b.keyRaw}:${eol}` +
      b.value.map((v) => `${indent}- ${serValue(v)}${eol}`).join('');
  }
  return `${b.keyRaw}: ${serValue(b.value)}${eol}`;
}

/** 文档 → 文本。**永远重新拼接**（不是返回原文）——契约 ② 就靠这条被真测到。 */
function renderDoc(doc) {
  if (!doc.fm) return doc.bom + doc.body;
  /* 给"原本没有 frontmatter"的文件加了一个键、又把最后一个键删掉 ⇒ 连那对 `---` 一起撤掉，
     否则会留下一个空 frontmatter（原文是纯正文，往返就不等了）。 */
  if (doc.invented && doc.blocks.length === 0) return doc.bom + doc.body;
  const fm = doc.blocks.map((b) => (b.dirty ? serializeBlock(b, doc.eol) : b.raw)).join('');
  return doc.bom + doc.openRaw + fm + doc.closeRaw + doc.body;
}

/* ── 读写单个键 ── */

function getField(doc, key) {
  const b = doc.blocks ? doc.blocks.find((x) => x.key === key) : undefined;
  if (!b) return undefined;
  /* 多行列表：把每个 `- 值` 收回数组 */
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

/** 设置一个键：已有就改那一块，没有就追加到末尾。值未变 ⇒ 不标 dirty（写回仍是原文）。 */
function setField(doc, key, value) {
  if (!doc.fm) {
    doc.fm = true;
    doc.invented = true;               /* 这对 `---` 是这个文档现造的，删光了要连它一起撤 */
    doc.openRaw = `---${doc.eol}`;
    doc.closeRaw = `---${doc.eol}`;
    doc.blocks = [];
    doc.body = doc.body;   /* 正文原样留在 closeRaw 之后 */
  }
  const b = doc.blocks.find((x) => x.key === key);
  if (b) {
    if (JSON.stringify(getField(doc, key)) !== JSON.stringify(value)) {
      b.value = value;
      b.dirty = true;
    }
    return doc;
  }
  doc.blocks.push({ key, keyRaw: quoteKey(key), value, raw: '', dirty: true });
  return doc;
}

/** 删一个键。返回是否真的删了。 */
function deleteField(doc, key) {
  if (!doc.blocks) return false;
  const i = doc.blocks.findIndex((x) => x.key === key);
  if (i < 0) return false;
  doc.blocks.splice(i, 1);
  return true;
}

/* ── 正文里「人写的那套结构」（只读，永远不写回）── */

/** 一行「字段」：`- 种族：普兽` / `* 身高：154cm | 性别：女`。
 *  `|` 分隔的多个字段拆成多条（用户的 芙兰.md 就是这么写的）。 */
function bodyFields(body) {
  const out = [];
  const re = /^[-*]\s+([^：:\n]{1,24})[：:]\s*(.*)$/;
  for (const line of String(body).split(/\r\n|\n|\r/)) {
    const m = re.exec(line);
    if (!m) continue;
    const raw = m[2].trim();
    const parts = raw.split(/\s*\|\s*/).filter(Boolean);
    let split = false;
    if (parts.length > 1) {
      const sub = [];
      for (const p of parts) {
        const mm = /^([^：:\n]{1,24})[：:]\s*(.*)$/.exec(p);
        if (!mm) { split = false; break; }
        sub.push({ key: mm[1].trim(), value: mm[2].trim() });
        split = true;
      }
      if (split) { for (const s of sub) out.push(s); continue; }
    }
    out.push({ key: m[1].trim(), value: raw });
  }
  return out;
}

/** 只读统计：给导入/报告用，不参与写回 */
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
  parseDoc, renderDoc, getField, setField, deleteField,
  parseValue, serValue, bodyFields, statsOf, splitLinesKeepEol,
};
