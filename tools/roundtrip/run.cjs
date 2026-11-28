/** 灵框 · 往返守卫（2026-11-28）
 *
 *  目的只有一个：证明「灵框能打开用户的既有 Obsidian 库、保存后一字不差」这件事成立，
 *  或者证明它不成立（那就别谈保留编辑）。
 *
 *  跑法：
 *    node tools/roundtrip/run.cjs                        # 默认扫 D:\Desktop\世界观资料整理
 *    node tools/roundtrip/run.cjs "D:\某个\obsidian库"    # 扫别的库
 *
 *  四项断言（每个 .md 文件都要过）：
 *    ① 身份：parse → render 与原文**逐字节**相同（含 BOM / CRLF / 缩进 / 引号 / 空行）
 *    ② 同值改写：把每个已有的键设成它现在的值 → 仍逐字节相同（不该因为"看了一眼"就脏）
 *    ③ 增删：加一个键 → 只多出一行且正文不动；删掉 → 回到原文
 *    ④ 正文不动：以上每一步 body 都必须是原 body
 *
 *  退出码：全过 0，有失败 1。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const io = require('./doc-io.cjs');

const DEFAULT_ROOT = 'D:\\Desktop\\世界观资料整理';

/* ── 工具 ── */

const linesOf = (s) => s.split(/\r\n|\n|\r/);

/** after 是否恰好比 before 多一行（其余行完全一致），返回插入的下一行号（0 基）或 -1 */
function oneLineAdded(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  if (b.length !== a.length + 1) return -1;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  for (let j = i; j < a.length; j++) if (a[j] !== b[j + 1]) return -1;
  return i;
}

function firstDiffLine(a, b) {
  const x = linesOf(a);
  const y = linesOf(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    if (x[i] !== y[i]) return `第 ${i + 1} 行：${JSON.stringify(x[i] ?? null)} → ${JSON.stringify(y[i] ?? null)}`;
  }
  return '（行内容相同，差在字节层面 —— 编码/EOL/BOM）';
}

/* ── 小样（不依赖真实库也能跑，锁住口径）── */

const FIXTURES = [
  {
    name: '用户写法：CRLF + tags 下面 4 空格列表',
    text: '---\r\ntags:\r\n    - 人物\r\n    - 第一世界\r\n---\r\n← [[整理/第一世界/角色|角色索引]]\r\n# 芙兰\r\n\r\n- 种族：普兽\r\n- 身高：154cm | 性别：女\r\n',
  },
  {
    name: '没有 frontmatter（待整理那种纯正文）',
    text: '# 📥 待整理-设定\n\n> 规矩：本页是设定入口。\n\n- 泡兵蚁 → [[设定/第一世界/生物/泡兵蚁|泡兵蚁]]\n',
  },
  {
    name: 'BOM + LF + 键带引号与冒号',
    text: '\ufeff---\n"身高(cm)": 170\ntags: [人物, 魔法]\n---\nbody\n',
  },
  {
    name: '引号键 + 含 # 的值（必须保持加引号）',
    text: '---\nnote: "第 #3 条"\ntitle: 芙兰\n---\n正文\n',
  },
  {
    name: 'frontmatter 里有空行与注释',
    text: '---\n# 说明书\ntags:\n    - a\n\nsize: 3\n---\n',
  },
  {
    name: '起始 --- 但没有收尾（当成纯正文）',
    text: '---\n没有收尾\n# 标题\n',
  },
  {
    name: '空 frontmatter',
    text: '---\n---\n正文\n',
  },
];

function checkText(text) {
  const fail = [];
  const doc = io.parseDoc(text);
  const hadFm = !!doc.fm;

  /* ① 身份 */
  const out = io.renderDoc(doc);
  if (out !== text) fail.push(`① 身份往返不一致 —— ${firstDiffLine(text, out)}`);

  /* ② 同值改写：每个已有的键设成它现在的值 */
  for (const key of (doc.blocks || []).filter((b) => b.key).map((b) => b.key)) {
    const d2 = io.parseDoc(text);
    io.setField(d2, key, io.getField(d2, key));
    const o2 = io.renderDoc(d2);
    if (o2 !== text) fail.push(`② 同值改写「${key}」把文件改了 —— ${firstDiffLine(text, o2)}`);
  }

  /* ③ 增删 + ④ 正文不动 */
  const d3 = io.parseDoc(text);
  const bodyBefore = d3.body;
  io.setField(d3, 'lk_roundtrip', 1);
  const added = io.renderDoc(d3);
  if (d3.body !== bodyBefore) fail.push('④ 加键之后正文变了');
  if (hadFm) {
    if (oneLineAdded(text, added) < 0) fail.push('③ 加一个键不是"只多一行"');
  } else {
    /* 原本没有 frontmatter：加一个键 = 在开头插 `---` / 键 / `---` 三行，正文原封不动跟在后面 */
    const pre = added.slice(0, added.length - text.length);
    const preLines = linesOf(pre).filter((l, i, arr) => !(i === arr.length - 1 && l === ''));
    if (!added.endsWith(text)) fail.push('③ 加键之后正文不是原样跟在后面');
    else if (preLines.length !== 3 || preLines[0] !== '---' || !preLines[1].startsWith('lk_roundtrip:') || preLines[2] !== '---') {
      fail.push(`③ 加键应插入 3 行（---/键/---），实际 ${preLines.length} 行`);
    }
  }
  io.deleteField(d3, 'lk_roundtrip');
  const back = io.renderDoc(d3);
  if (back !== text) fail.push(`③ 删键后没回到原文 —— ${firstDiffLine(text, back)}`);

  return fail;
}

/* ── 扫真实库 ── */

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;          /* .obsidian / .trash 不扫 */
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.md$/i.test(ent.name)) out.push(p);
  }
  return out;
}

function main() {
  const root = process.argv[2] || DEFAULT_ROOT;
  let bad = 0;
  const report = [];

  console.log('── 小样 ──');
  for (const f of FIXTURES) {
    const fail = checkText(f.text);
    console.log(`${fail.length ? 'FAIL' : 'ok  '}  ${f.name}`);
    for (const m of fail) console.log(`      ${m}`);
    bad += fail.length ? 1 : 0;
  }

  if (!fs.existsSync(root)) {
    console.log(`\n（跳过真实库：${root} 不存在）`);
    return bad ? 1 : 0;
  }

  const files = walk(root, []);
  const stat = { fm: 0, tagsOnly: 0, bodyFieldFiles: 0, bodyFieldLines: 0, links: 0, tables: 0, headings: 0 };
  const keyHist = new Map();
  const bodyKeyHist = new Map();
  const failures = [];
  let identityOk = 0;

  for (const p of files) {
    const buf = fs.readFileSync(p);
    const text = buf.toString('utf8');
    /* 编码兜底：非 UTF-8 的文件 decode→encode 就不再相同，这时直接判失败并说清原因，
       不要把它混进"格式问题"里（用户的库是 UTF-8，真出现别的编码得单独处理） */
    const roundtripBuf = Buffer.from(text, 'utf8');
    if (!roundtripBuf.equals(buf)) { failures.push([p, ['读不清：文件不是合法 UTF-8（decode→encode 字节不同）']]); continue; }

    const fail = checkText(text);
    if (fail.length) failures.push([p, fail]);
    else identityOk++;

    const s = io.statsOf(text);
    if (s.hasFm) stat.fm++;
    if (s.hasFm && s.fmKeys.every((k) => k === 'tags')) stat.tagsOnly++;
    if (s.bodyFields) stat.bodyFieldFiles++;
    stat.bodyFieldLines += s.bodyFields;
    stat.links += s.links;
    stat.tables += s.tables;
    stat.headings += s.headings;
    for (const k of s.fmKeys) keyHist.set(k, (keyHist.get(k) || 0) + 1);
    for (const f of io.bodyFields(io.parseDoc(text).body)) bodyKeyHist.set(f.key, (bodyKeyHist.get(f.key) || 0) + 1);
  }

  const top = (m, n = 10) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([k, v]) => `${k} ${v}`).join(' / ');

  console.log(`\n── 真实库 ${root} ──`);
  console.log(`文件            ${files.length}`);
  console.log(`全项通过        ${identityOk}/${files.length}`);
  console.log(`有 frontmatter  ${stat.fm}（其中"只有 tags" ${stat.tagsOnly}）`);
  console.log(`frontmatter 键  ${top(keyHist) || '（无）'}`);
  console.log(`正文「- 键：值」 ${stat.bodyFieldFiles} 个文件 / ${stat.bodyFieldLines} 行`);
  console.log(`正文键频次      ${top(bodyKeyHist) || '（无）'}`);
  console.log(`[[链接]] ${stat.links} · 表格 ${stat.tables} · 标题 ${stat.headings}`);

  if (failures.length) {
    console.log(`\n── 失败 ${failures.length} 个（列前 5）──`);
    for (const [p, fail] of failures.slice(0, 5)) {
      console.log(`${path.relative(root, p)}`);
      for (const m of fail.slice(0, 3)) console.log(`   ${m}`);
    }
  } else {
    console.log('\n全部通过：读进来、写回去，一个字节都没动。');
  }
  report.push(...failures);
  return failures.length || bad ? 1 : 0;
}

process.exitCode = main();
