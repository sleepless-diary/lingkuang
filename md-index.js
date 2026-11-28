/** 灵框 · 索引笔记的解析与写回（第一百四十七轮，2026-11-28）
 *
 *  目标（`docs/PRODUCT-DECISION-2026-11-28.md` §4）：**时间线 = 一个索引文件，节点 = 文件里的一行**。
 *  - 轻节点：`1264年：第二次蚀渊入侵`  —— 没有文件，属性只有年份
 *  - 重节点：`1264年：[[第二次蚀渊入侵]]` —— 属性去目标文件的 frontmatter 里读
 *  - 区间：  `870—913年：白色国王`
 *
 *  同一套语法还要吃得下「分类索引」那种形状（用户库里 `整理/第一世界/历史.md`）：
 *    `- [[设定/第一世界/蚀/蚀窟|蚀窟]] —— 生态与习性`
 *    `## 蚀系`（小节）
 *
 *  三条硬约定（和 doc-io 同源）：
 *    ① **不理解的行走样保留**（面包屑 `← [[索引]]`、空行、任意说明文字）—— 它们只算 unparsed。
 *    ② 没改过的行**逐字节**写回；只有被编辑的那一行重新生成。
 *    ③ 行序 = 文件顺序，**不排序**（用户的时间线文件本来就不是按年份排的；排序是轴视图的事）。
 */

'use strict';

/* ── 行工具（与 doc-io 同一口径，独立一份避免互相 import 成环） ── */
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
const stripEol = (l) => l.replace(/(\r\n|\n|\r)$/, '');
const eolOf = (l) => { const m = /(\r\n|\n|\r)$/.exec(l); return m ? m[1] : ''; };

/* ── 语法 ── */

/** 带年份的行：`312年：标题` / `870—913年：标题` / `- 1805年：标题` / `-800年：标题`（负数年） */
const DATED = /^(\s*)([-*]\s+)?(-?\d{1,9})\s*年?(?:\s*[—–~～]\s*(-?\d{1,9})\s*年?)?\s*[：:]\s*(.*)$/;
/** 行内链接：`[[目标]]` / `[[目标|显示]]` */
const LINK = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/;

/** 说明文字前面的分隔符：`——` / `—` / `–` / `:` / `：` / `-`（只吃一层，剩下的原样留着） */
function stripNoteSep(s) {
  return String(s || '').replace(/^\s*(?:—{1,2}|–|[-:：])\s*/, '');
}

/** 一条时间线里的日期描述（给轴用；不参与写回） */
function precisionOf(start, end) {
  if (end !== undefined && end !== null && end !== start) return 'range';
  return 'year';
}

/** 把开头的 frontmatter 整块摘出来（原样保留，不当正文解析）。
 *  索引文件的 `tags:` 之类归 frontmatter 管，正文只认事件行与链接行。 */
function splitHead(text) {
  const src = String(text);
  const bom = src.startsWith('\ufeff') ? '\ufeff' : '';
  const rest = src.slice(bom.length);
  const m = /^---[ \t]*(\r\n|\n|\r)/.exec(rest);
  if (!m) return { head: bom, body: rest };
  const lines = splitLinesKeepEol(rest.slice(m[0].length));
  for (let i = 0; i < lines.length; i++) {
    if (/^---[ \t]*(\r\n|\n|\r)$/.test(lines[i])) {
      return { head: bom + m[0] + lines.slice(0, i + 1).join(''), body: lines.slice(i + 1).join('') };
    }
  }
  return { head: bom, body: rest };   /* 没有收尾 --- ⇒ 不认，整份当正文 */
}

/**
 * 文本 → 索引文档。
 * 返回 { eol, head, lines: [{ raw }], entries: [...], title, sections, back, unparsed }
 * `entries[i].line` 指向 lines 的下标（写回时就按它定位）。
 */
function parseIndex(text) {
  const { head, body } = splitHead(text);
  const rawLines = splitLinesKeepEol(body);
  const eol = rawLines.length && eolOf(rawLines[0]) ? eolOf(rawLines[0]) : '\n';
  const doc = {
    raw: String(text), eol, head,
    lines: rawLines.map((raw) => ({ raw })),
    entries: [], title: '', sections: [], back: null, unparsed: [],
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = stripEol(rawLines[i]);
    const trimmed = line.trim();
    if (!trimmed) continue;

    /* 面包屑 `← [[索引]]`：是导航，不是条目 —— 但也不该算"看不懂的行" */
    const back = /^[←<]\s*-?\s*(\[\[[^\]]+\]\])/.exec(line);
    if (back) { doc.back = LINK.exec(back[1])[1].trim(); continue; }

    /* 标题 / 小节（写回不动它们） */
    const h1 = /^#\s+(.*)$/.exec(line);
    if (h1) { doc.title = h1[1].trim(); continue; }
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2) { doc.sections.push({ title: h2[1].trim(), line: i, from: doc.entries.length }); continue; }

    /* 带年份的事件行（可以不列表） */
    const d = DATED.exec(line);
    if (d) {
      const start = Number(d[3]);
      const end = d[4] !== undefined ? Number(d[4]) : undefined;
      const rest = d[5] ?? '';
      const link = LINK.exec(rest);
      doc.entries.push({
        kind: 'dated', line: i,
        indent: d[1] || '', bullet: (d[2] || '').trim() || '',
        start, end,
        precision: precisionOf(start, end),
        link: link ? link[1].trim() : '',
        alias: link ? (link[2] || '').trim() : '',
        /* 标题：去掉链接之后剩下的字（链接存在时，标题取显示名） */
        title: link ? (link[2] || link[1]).trim() : stripNoteSep(stripTrailingParen(rest)),
        note: link ? stripNoteSep(rest.slice(link[0].length)) : parenNote(rest),
        raw: rawLines[i],
      });
      continue;
    }

    /* 分类索引行：`- [[…]] —— 说明` */
    const bullet = /^(\s*)([-*]\s+)/.exec(line);
    if (bullet) {
      const rest = line.slice(bullet[0].length);
      const link = LINK.exec(rest);
      if (link) {
        doc.entries.push({
          kind: 'link', line: i,
          indent: bullet[1], bullet: bullet[2].trim(),
          start: undefined, end: undefined, precision: '',
          link: link[1].trim(),
          alias: (link[2] || '').trim(),
          title: (link[2] || link[1]).trim(),
          note: stripNoteSep(rest.slice(link[0].length)),
          raw: rawLines[i],
        });
        continue;
      }
    }

    doc.unparsed.push({ line: i, raw: rawLines[i] });
  }
  return doc;
}

/** 行尾的 `（…）` 括注（只认全角括号；他写 `现在（星言 13 岁，出发）`） */
function parenNote(s) {
  const m = /^(.*?)\s*[（(]([^）)]*)[）)]\s*$/.exec(s);
  return m ? m[2].trim() : '';
}
function stripTrailingParen(s) {
  const m = /^(.*?)\s*[（(][^）)]*[）)]\s*$/.exec(s);
  return m ? m[1] : s;
}

/** 文档 → 文本。没被改过的行原样拼回（身份往返就靠这条）。 */
function renderIndex(doc) {
  return doc.head + doc.lines.map((l) => l.raw).join('');
}

/** 一条 dated 行重新生成（只在真的改了的时候调用） */
function fmtDated(e) {
  const bullet = e.bullet ? `${e.bullet} ` : '';
  const year = e.end !== undefined && e.end !== null && e.end !== e.start ? `${e.start}—${e.end}年` : `${e.start}年`;
  const body = e.link ? `[[${e.link}${e.alias ? `|${e.alias}` : ''}]]${e.note ? ` —— ${e.note}` : ''}` : `${e.title}${e.note ? `（${e.note}）` : ''}`;
  return `${e.indent}${bullet}${year}：${body}`;
}

/** 改一条的年份（只重写那一行；其余行一个字节不动） */
function setYear(doc, entryIndex, start, end) {
  const e = doc.entries[entryIndex];
  if (!e || e.kind !== 'dated') return false;
  if (e.start === start && e.end === end) return false;
  e.start = start;
  e.end = end;
  e.precision = precisionOf(start, end);
  const eol = eolOf(doc.lines[e.line].raw) || doc.eol;
  doc.lines[e.line].raw = fmtDated(e) + eol;
  return true;
}

/** 末尾追加一条（返回新条目的下标）。`after` = 插在第几条之后（缺省 = 接在最后一条事件后面）。
 *
 *  实现上只有一条纪律：**不许改动已有行的字节**。所以「原文件末尾没有换行」这种情况不是给上一行
 *  补一个换行（那会留下痕迹、删回来就不等了），而是让新行自己**以换行开头**。 */
function addEntry(doc, { start, end, title, link = '', alias = '', note = '', bullet = '' }, after) {
  const text = fmtDated({ indent: '', bullet, start, end, title, link, alias, note });
  const lastEntry = doc.entries.length ? doc.entries[doc.entries.length - 1] : null;
  const at = after === undefined || after === null
    ? (lastEntry ? lastEntry.line + 1 : doc.lines.length)
    : (doc.entries[after]?.line + 1 ?? doc.lines.length);
  const prev = doc.lines[at - 1];
  const leadEol = prev && !eolOf(prev.raw) ? doc.eol : '';
  const trailEol = prev && eolOf(prev.raw) ? doc.eol : '';
  const raw = leadEol + text + trailEol;
  doc.lines.splice(at, 0, { raw });
  /* 行下标整体后移：所有 entry 的 line >= at 都要 +1 */
  for (const e of doc.entries) if (e.line >= at) e.line++;
  const entry = {
    kind: 'dated', line: at, indent: '', bullet, start, end,
    precision: precisionOf(start, end), link, alias,
    title: link ? (alias || link) : title, note,
    raw,
  };
  const pos = after === undefined || after === null ? doc.entries.length : after + 1;
  doc.entries.splice(pos, 0, entry);
  return pos;
}

/** 删一条（只删那一行） */
function removeEntry(doc, entryIndex) {
  const e = doc.entries[entryIndex];
  if (!e) return false;
  doc.lines.splice(e.line, 1);
  doc.entries.splice(entryIndex, 1);
  for (const x of doc.entries) if (x.line > e.line) x.line--;
  return true;
}

/** 改一条的标题（重节点：改 `[[…|别名]]` 的别名；轻节点：改冒号后面的字）。只重写那一行。 */
function setTitle(doc, entryIndex, title) {
  const e = doc.entries[entryIndex];
  if (!e || e.kind !== 'dated') return false;
  const next = String(title ?? '').trim();
  if (!next || next === e.title) return false;
  const eol = eolOf(doc.lines[e.line].raw) || doc.eol;
  if (e.link) { e.alias = next; e.title = next; } else { e.title = next; }
  doc.lines[e.line].raw = fmtDated(e) + eol;
  return true;
}

/** 按「标题 + 行号」定位一条（行号对不上时退回按标题找 —— 插入/删除会让行号漂）。 */
function findEntry(doc, { title, line }) {
  const dated = doc.entries.filter((e) => e.kind === 'dated');
  if (line !== undefined && line !== null) {
    const byLine = dated.find((e) => e.line === line && (!title || e.title === title));
    if (byLine) return byLine;
  }
  return dated.find((e) => e.title === title) ?? null;
}

/** 稳定短 id：同一个时间线里「同标题 = 同一条」。
 *  为什么不用行号：插入一行会让它下面所有节点的 id 全变 ⇒ 选中 / 撤销 / 演变帧的锚点全断。
 *  为什么能接受「改标题 = 换了一条」：改标题本来就是这个意思（旧的那条没了、新的那条出现）。 */
function stableId(seed) {
  let h = 5381;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 'ix-' + h.toString(36);
}

/** 把「灵框里的一个节点」写回索引文件（只改它那一行）。
 *  `node` 只需要 `{ indexTitle?, indexLine?, title?, year?, endYear? }` —— 主进程从 store 里拿到什么就传什么。
 *  找不到那一条（文件被人在外部删了行）时 `changed: false`，调用方什么都不做。 */
function applyNodeToIndex(text, node) {
  const doc = parseIndex(text);
  const e = findEntry(doc, { title: node.indexTitle || node.title, line: node.indexLine });
  if (!e) return { text, changed: false };
  const i = doc.entries.indexOf(e);
  let changed = false;
  if (node.year !== undefined && node.year !== null && e.start !== node.year) {
    changed = setYear(doc, i, node.year, node.endYear) || changed;
  }
  if (node.title && e.title !== node.title) changed = setTitle(doc, i, node.title) || changed;
  return { text: changed ? renderIndex(doc) : text, changed };
}

module.exports = {
  parseIndex, renderIndex, fmtDated, setYear, setTitle, addEntry, removeEntry, findEntry,
  applyNodeToIndex, precisionOf, splitLinesKeepEol, stableId,
};
