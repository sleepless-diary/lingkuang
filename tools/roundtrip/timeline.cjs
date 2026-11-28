/** 灵框 · 索引笔记往返守卫（第一百四十七轮，2026-11-28）
 *
 *  守 `tools/roundtrip/timeline-index.cjs`：**时间线 = 一个索引文件，节点 = 一行**。
 *  用的是用户的真实库（`D:\Desktop\世界观资料整理`）—— 24 行的 `时间线.md` 与
 *  分类索引 `整理/第一世界/历史.md`，两种形状都要吃得下、写回去一个字节不动。
 *
 *  跑法：`node tools/roundtrip/timeline.cjs ["D:\某个\obsidian库"]`
 *  退出码：全过 0。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const idx = require('./timeline-index.cjs');

const DEFAULT_ROOT = 'D:\\Desktop\\世界观资料整理';
const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
/* 行序列：只吃掉"收尾换行造成的那个空串"（恰一个），**不吃真正的空行** ——
   否则末尾本来就有的空行会被两边吃掉不同多，"+一行"的断言假红。 */
const linesOf = (s) => { const a = s.split(/\r\n|\n|\r/); if (a.length && a[a.length - 1] === '') a.pop(); return a; };
function oneLineAdded(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  if (b.length !== a.length + 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  for (let j = i; j < a.length; j++) if (a[j] !== b[j + 1]) return false;
  return true;
}
function firstDiff(a, b) {
  const x = linesOf(a), y = linesOf(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return `第 ${i + 1} 行：${JSON.stringify(x[i])} → ${JSON.stringify(y[i])}`;
  return '（行相同，差在字节层面）';
}
function changedLines(a, b) {
  const x = linesOf(a), y = linesOf(b);
  let n = 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) n++;
  return n;
}

/* ── 小样：把语法钉住 ── */
const FIXTURES = [
  { name: '区间 + 括注（用户的 `1805年：发现星魂（+16）` / `870—913年：白色国王`）', text: '# 时间线\n\n870—913年：白色国王\n1805年：发现星魂（+16）\n' },
  { name: '负数年 / 无「年」字 / 列表符', text: '- -800年：上古\n* 312：王国建立\n' },
  { name: '重节点（行末带双链）', text: '1264年：[[第二次蚀渊入侵]]\n' },
  { name: 'CRLF', text: '# 时间线\r\n312年：甲\r\n313年：乙\r\n' },
  { name: '分类索引（`- [[…]] —— 说明` + 小节 + 面包屑）', text: '← [[整理/第一世界/索引|返回第一世界]]\n## 蚀系\n- [[设定/第一世界/蚀/蚀窟|蚀窟]]\n- [[设定/第一世界/生物/蚀兽|蚀兽]] —— 生态与习性\n' },
];

function checkText(text) {
  const fail = [];
  const doc = idx.parseIndex(text);
  /* ① 身份 */
  const out = idx.renderIndex(doc);
  if (out !== text) fail.push(`① 身份往返不一致 —— ${firstDiff(text, out)}`);

  /* ② 不该有漏网的"像条目"的行 */
  for (const u of doc.unparsed) {
    const t = u.raw.trim();
    if (/^[-*]?\s*-?\d+\s*年?\s*[：:]/.test(t)) fail.push(`② 带年份的行没被解析：${JSON.stringify(t)}`);
    if (/^[-*]\s*\[\[/.test(t)) fail.push(`② 列表链接没被解析：${JSON.stringify(t)}`);
  }

  /* ③ 末尾加一条 → 只多一行；删掉 → 回到原文 */
  const d2 = idx.parseIndex(text);
  idx.addEntry(d2, { start: 9999, title: '守卫探针' });
  const added = idx.renderIndex(d2);
  if (!oneLineAdded(text, added)) fail.push('③ 加一条不是"只多一行"');
  const i2 = d2.entries.findIndex((e) => e.start === 9999);
  idx.removeEntry(d2, i2);
  const back = idx.renderIndex(d2);
  if (back !== text) fail.push(`③ 删掉后没回到原文 —— ${firstDiff(text, back)}`);

  /* ④ 改年份 → 只有那一行变，且新行仍能解析回同一个年 */
  const d3 = idx.parseIndex(text);
  const dated = d3.entries.find((e) => e.kind === 'dated');
  if (dated) {
    const ok = idx.setYear(d3, d3.entries.indexOf(dated), 4242, undefined);
    const rendered = idx.renderIndex(d3);
    const n = changedLines(text, rendered);
    if (!ok) fail.push('④ 改年份没有改动那一行');
    else if (n !== 1) fail.push(`④ 改年份影响了 ${n} 行（应该只有 1 行）`);
    else if (!/4242/.test(rendered)) fail.push('④ 新行里没有新年份');
    else {
      const again = idx.parseIndex(rendered);
      const e2 = again.entries.find((e) => e.kind === 'dated');
      if (!e2 || e2.start !== 4242) fail.push('④ 改完之后再解析，读不回 4242');
    }
  }

  /* ⑤ `applyNodeToIndex`（主进程写回走的就是它）：年份 / 标题都只改那一行，括注保留 */
  if (dated) {
    const r1 = idx.applyNodeToIndex(text, { indexTitle: dated.title, year: 4242 });
    if (!r1.changed) fail.push('⑤ 改年份没有生效');
    else if (changedLines(text, r1.text) !== 1) fail.push(`⑤ 改年份影响了 ${changedLines(text, r1.text)} 行`);
    else if (dated.note && !r1.text.includes(`（${dated.note}）`) && !r1.text.includes(`(${dated.note})`)) fail.push('⑤ 改年份把行尾括注丢了');

    const r2 = idx.applyNodeToIndex(text, { indexTitle: dated.title, title: '守卫探针·改', year: dated.start });
    if (!r2.changed || !r2.text.includes('守卫探针·改')) fail.push('⑤ 改标题没有生效');

    const r3 = idx.applyNodeToIndex(text, { indexTitle: '根本不存在的条目', year: 1 });
    if (r3.changed || r3.text !== text) fail.push('⑤ 找不到那一条时不该动文件');
  }
  return fail;
}

function main() {
  const root = process.argv[2] || DEFAULT_ROOT;

  console.log('── 小样 ──');
  let bad = 0;
  for (const f of FIXTURES) {
    const fail = checkText(f.text);
    console.log(`${fail.length ? 'FAIL' : 'ok  '}  ${f.name}`);
    for (const m of fail) { console.log(`      ${m}`); }
    if (fail.length) bad++;
  }

  if (!fs.existsSync(root)) { console.log(`\n（跳过真实库：${root} 不存在）`); return bad ? 1 : 0; }

  const TL = path.join(root, '设定', '第一世界', '时间线.md');
  const HIST = path.join(root, '整理', '第一世界', '历史.md');

  console.log('\n── 真实文件 ──');
  if (fs.existsSync(TL)) {
    const text = fs.readFileSync(TL, 'utf8');
    const fail = checkText(text);
    const doc = idx.parseIndex(text);
    const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim()).length;
    const dated = doc.entries.filter((e) => e.kind === 'dated');
    const range = dated.find((e) => e.precision === 'range');
    const paren = dated.find((e) => e.note === '+16');
    let unsorted = 0;
    for (let i = 1; i < dated.length; i++) if (dated[i].start < dated[i - 1].start) unsorted++;
    check(`时间线.md 解析出 ${dated.length} 条、看不懂的行 0 条`, dated.length === 24 && doc.unparsed.length === 0, { entries: dated.length, unparsed: doc.unparsed.map((u) => u.raw.trim()), back: doc.back });
    check('区间 `870—913年：白色国王` 认出 870..913', !!range && range.start === 870 && range.end === 913, range && [range.start, range.end, range.title]);
    check('括注 `1805年：发现星魂（+16）` 拆成标题 + 注', !!paren && paren.title === '发现星魂' && paren.note === '+16', paren && [paren.title, paren.note]);
    check('往返 + 增删 + 改年份', fail.length === 0, fail);
    check(`文件顺序不是按年份排的（${unsorted} 处倒序）—— 轴视图必须自己排，文件不重排`, unsorted > 0, unsorted);
  } else {
    check('时间线.md 存在', false, TL);
  }

  if (fs.existsSync(HIST)) {
    const text = fs.readFileSync(HIST, 'utf8');
    const doc = idx.parseIndex(text);
    const links = doc.entries.filter((e) => e.kind === 'link');
    const fail = checkText(text);
    check(`历史.md 解析出 ${links.length} 条链接、${doc.sections.length} 个小节`, links.length === 8 && doc.sections.length === 3, { links: links.length, sections: doc.sections.map((s) => s.title), unparsed: doc.unparsed.map((u) => u.raw.trim()) });
    check('分类索引的往返 / 增删 / 改年份', fail.length === 0, fail);
  } else {
    check('历史.md 存在', false, HIST);
  }

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  return pass === results.length ? 0 : 1;
}

process.exitCode = main();
