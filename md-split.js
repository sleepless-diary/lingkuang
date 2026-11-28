/** 灵框 · 散文本的「切块」层（第一百五十五轮，2026-11-28）
 *
 *  导入别人的散文件，第一步不是"识别字段"，是**把一大段文本切成块**。
 *  原因（用户 2026-11-28）：「键：值只是我的习惯，其他人可能会不一样，比如用英文冒号，
 *  或者世界观文件是一大段描述性文本，根本没有属性行」。
 *
 *  所以产物分两层，**层 0 必须无条件成立**：
 *    · 层 0（任何文本）：切块 + 每块一个标题。字段可以是 0 个 —— 那不是失败。
 *    · 层 1（有线索时）：块里的 `键：值` 行抽成字段、`NNN年：` 认成时间线行。
 *
 *  三条纪律：
 *    ① **不认死某一种分隔符**：`：` `:` `＝` `=` 都算候选，靠"形状"判（短键 + 分隔符 + 短值 + 成片出现），
 *       而不是靠"支持的写法清单"。
 *    ② **宁可少抽，不可乱抽**：一个块里至少 2 条键值行才算字段区 —— 散文里偶尔一个冒号不该被当成字段。
 *    ③ **一块都切不出来也算成功**（整份文件没有标题也没有空行 ⇒ 一条块，正文是全文），
 *       用户之后可以在正文里把一段"提"成条目（那是编辑能力，不是解析能力）。
 */

'use strict';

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

const HEAD = /^(#{1,6})[ \t]+(.*?)[ \t]*$/;

/** 一行像不像「键：值」。判据全是**形状**，与分隔符是哪个字符无关。 */
function fieldLine(bare) {
  const m = /^([^\s：:=＝]{1,10})[ \t]*[：:＝=][ \t]*(.*)$/.exec(bare);
  if (!m) return null;
  const key = m[1].trim();
  const value = m[2].trim();
  if (!key || !value) return null;
  if (value.length > 60) return null;                 /* 太长的多半是句子 */
  /* 值里出现句号/问号/感叹号/分号 ⇒ 那是**一句散文带个冒号**，不是字段。
     实测踩到：`主要分为三块大陆：雅缇娜大陆，启源大陆，隆克里。除此之外还有神界和蚀渊` */
  if (/[。！？；!?;]/.test(value)) return null;
  if (bare.length > 90) return null;
  return { key, value };
}

/** 键像不像"年份"（`80年` / `1264` / `-800年`）—— 用来把整块认成**时间线**而不是字段表 */
function isYearKey(key) {
  return /^-?\d{1,9}\s*年?$/.test(String(key).trim());
}

/** 一串行里的字段（允许字段之间夹空行 —— 用户就是这么写的）。≥2 条才算。 */
function fieldsOf(lines) {
  const out = [];
  for (const raw of lines) {
    const f = fieldLine(stripEol(raw));
    if (f) out.push(f);
  }
  return out.length >= 2 ? out : [];
}

/** 标题：有 `#` 用 `#`；没有就取块的第一句（截 18 字）。 */
function autoTitle(lines) {
  for (const raw of lines) {
    const s = stripEol(raw).trim();
    if (!s) continue;
    const head = s.replace(/[。！？!?].*$/, '');
    return (head.length > 18 ? head.slice(0, 18) + '…' : head) || '(无标题)';
  }
  return '(空块)';
}

/**
 * 文本 → 块数组。两种切法：
 *  · 有标题行 ⇒ 按标题切（标题级别原样记在 `level` 里，**不解释它是什么**）；
 *  · 没有标题行 ⇒ 按空行切段（每个自然段一块）。
 * 一块都没有（整份文件没空行）⇒ 一条块，正文是全文。
 */
function parseLoose(text) {
  const src = String(text ?? '');
  const lines = splitLinesKeepEol(src);
  const eol = lines.length ? (eolOf(lines[0]) || '\n') : '\n';
  const hasHeadings = lines.some((l) => HEAD.test(stripEol(l)));

  const blocks = [];
  let cur = null;
  const push = () => { if (cur) blocks.push(cur); };
  let buf = [];

  if (hasHeadings) {
    for (let i = 0; i < lines.length; i++) {
      const bare = stripEol(lines[i]);
      const h = HEAD.exec(bare);
      if (h) {
        if (cur) { cur.lines = buf; push(); }
        cur = { level: h[1].length, title: h[2].trim() || '(无标题)', startLine: i, headLine: bare };
        buf = [];
        continue;
      }
      buf.push(lines[i]);
    }
    if (cur) { cur.lines = buf; push(); }
  } else {
    /* 空行切段：连续非空行 = 一块 */
    let start = 0;
    let acc = [];
    for (let i = 0; i < lines.length; i++) {
      if (stripEol(lines[i]).trim() === '') {
        if (acc.length) { blocks.push({ level: 0, title: autoTitle(acc), startLine: start, headLine: '', lines: acc }); acc = []; }
        continue;
      }
      if (!acc.length) start = i;
      acc.push(lines[i]);
    }
    if (acc.length) blocks.push({ level: 0, title: autoTitle(acc), startLine: start, headLine: '', lines: acc });
  }

  for (const b of blocks) {
    b.fields = fieldsOf(b.lines);
    b.body = b.lines.map(stripEol).join('\n').replace(/^\s*\n+/, '').replace(/\s+$/, '');
    b.text = (b.headLine ? b.headLine + '\n' : '') + b.lines.map((l) => l).join('');
    /* 块的性质（只是**候选**，不是判决）：
       · 键几乎全是年份 ⇒ 时间线
       · 标题是「第N话/章/回/幕/集」⇒ 故事
       · 有 ≥2 条键值 ⇒ 字段表
       · 其余 ⇒ 散文 */
    const yearKeys = b.fields.filter((f) => isYearKey(f.key)).length;
    /* ≥2 条年份行就算时间线：真实原稿里"时间线"那一节可能只有两三条，
       硬要求 ≥3 会把短时间线当成字段表（实测踩到：2 条的 fixture 没被认出来）。 */
    if (b.fields.length >= 2 && yearKeys >= Math.ceil(b.fields.length * 0.8)) b.kind = 'timeline';
    else if (/第[一二三四五六七八九十百千\d]+[话章回幕集]/.test(b.title)) b.kind = 'story';
    else if (b.fields.length) b.kind = 'fields';
    else b.kind = 'prose';
  }

  return {
    eol,
    hasHeadings,
    blocks,
    stats: {
      lines: lines.length,
      blocks: blocks.length,
      headings: lines.filter((l) => HEAD.test(stripEol(l))).length,
      blocksWithFields: blocks.filter((b) => b.fields.length).length,
      fieldLines: blocks.reduce((n, b) => n + b.fields.length, 0),
      timelines: blocks.filter((b) => b.kind === 'timeline').length,
      stories: blocks.filter((b) => b.kind === 'story').length,
    },
  };
}

module.exports = { parseLoose, fieldLine, fieldsOf, autoTitle, splitLinesKeepEol };
