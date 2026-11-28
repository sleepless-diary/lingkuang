/** 灵框 · **导入写回**守卫（第一百五十一轮，2026-11-28）
 *
 *  导入来的笔记不是灵框格式：没有 `#正文：` 段、frontmatter 是作者自己的。
 *  写回它们只有两条规则，`md-doc.js` 的 `applyImportedEntity` / `replaceWholeBody` 就是这两条：
 *    ① 没有 `#正文：` 段 ⇒ **整段正文替换**（否则会在原文上面再长出一份 `#正文：` 副本）；
 *    ② 已经有 `#正文：` 段 ⇒ 只动那一段。
 *  两条都必须：内容没变就返回原文（不写盘）、frontmatter 一个键都不删。
 *
 *  跑法：`node tools/roundtrip/import.cjs`（纯 Node，不用起应用）
 */

'use strict';

const md = require('../../md-doc.js');

const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const L = (s) => s.split(/\r\n|\n|\r/);
function diffOf(a, b) {
  const x = L(a), y = L(b), out = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push([i + 1, x[i], y[i]]);
  return out;
}

/* 用户的笔记：有 frontmatter（含 tags 缩进列表）、正文是散文、**没有** `#正文：` 段 */
const NOTE = [
  '---',
  'tags:',
  '    - 历史',
  '    - 第一世界',
  'draw: 1',
  '---',
  '# 第二次蚀渊入侵',
  '',
  '1264 年，蚀渊从北方裂口涌出。',
  '',
  '## 后果',
  '',
  '- 三座城被吞',
  '',
].join('\n');

/* ① 什么都没改 ⇒ 返回原文（不写盘） */
{
  const out = md.applyImportedEntity(NOTE, { doc: '# 第二次蚀渊入侵\n\n1264 年，蚀渊从北方裂口涌出。\n\n## 后果\n\n- 三座城被吞' });
  check('① 内容没变 ⇒ 逐字节返回原文', out === NOTE, diffOf(NOTE, out));
}

/* ② 改一句话 ⇒ 只变那一行；frontmatter（含 tags 缩进列表）一个字节不动 */
{
  const out = md.applyImportedEntity(NOTE, { doc: '# 第二次蚀渊入侵\n\n1264 年，蚀渊从北方裂口涌出。\n\n## 后果\n\n- 三座城被吞\n- 北境失联' });
  /* 比较去掉结尾空白后的内容：整段替换会按原文件的换行习惯补/不补末尾换行，
     那不是内容变化（`diffOf` 会因为那一个空行多报一条）。 */
  const a = NOTE.replace(/\s+$/, '');
  const b = out.replace(/\s+$/, '');
  check('② 只多出改动的那一行', b === a + '\n- 北境失联', { a: a.slice(-16), b: b.slice(-16) });
  check('② frontmatter 原样（tags 缩进列表 + draw 都在）', out.startsWith(NOTE.slice(0, NOTE.indexOf('# 第二次蚀渊入侵'))), null);
  check('② 没有长出 `#正文：` 副本', !out.includes('#正文：'), null);
}

/* ③ 已经有 `#正文：` 段的笔记 ⇒ 只动那一段，外面的小节不碰 */
{
  const withTag = [
    '---',
    'id: n1',
    'title: 有正文段的节点',
    'tags:',
    '    - 事件',
    '---',
    '#描述：',
    '一句话描述。',
    '',
    '#正文：',
    '旧正文。',
    '',
    '## 作者自留的小节',
    '不该被删。',
    '',
  ].join('\n');
  /* ⚠️ `#正文：` 段一直延伸到下一个 `#标签：` 或文件末尾 —— 所以"作者自留的小节"在段内，
     改正文会连它一起换掉（这是段语义，`mdToNode` 也是这么读的）。这里断言的是
     **`#描述：` 段与 frontmatter 不受影响**。 */
  const out = md.applyImportedEntity(withTag, { doc: '新正文。' });
  check('③ 有 `#正文：` 段时只换那一段', out.includes('#正文：\n新正文。') && !out.includes('旧正文。'), null);
  check('③ `#描述：` 段与 tags 都还在', out.includes('#描述：\n一句话描述。') && out.includes('    - 事件'), null);
}

/* ④ CRLF 的笔记：整段替换之后仍然是 CRLF */
{
  const crlf = NOTE.replace(/\n/g, '\r\n');
  const out = md.replaceWholeBody(crlf, '整段换掉');
  check('④ CRLF 笔记整段替换后仍是 CRLF',
    out.includes('\r\n') && !/[^\r]\n/.test(out.replace(/\r\n/g, '')), out.slice(0, 30));
  check('④ CRLF 笔记的 frontmatter 原样', out.startsWith(crlf.slice(0, crlf.indexOf('# 第二次蚀渊入侵'))), null);
}

/* ⑤ 空 doc ⇒ 把正文清空，但 frontmatter 留着 */
{
  const out = md.replaceWholeBody(NOTE, '');
  check('⑤ 清空正文：frontmatter 还在、正文空了',
    out.startsWith('---\r\n') || out.startsWith('---\n'), JSON.stringify(out.slice(-20)));
  check('⑤ 清空后 tags 没丢', out.includes('    - 第一世界'), null);
}

/* ⑥ 正文里的 `- 键：值` 字段行：改一个字段只动那一段；`|` 串多个字段时不能连带别人 */
{
  const body = '# 芙兰\n\n- 种族：普兽\n- 身高：154cm | 性别：女\n\n正文在下面。\n';
  const note = '---\ntags:\n    - 人物\n---\n' + body;

  const a = md.withBodyFields(body, { 种族: '兽人' });
  check('⑥ 改一个字段只动那一段', a.includes('- 种族：兽人') && a.includes('- 身高：154cm | 性别：女'), a);

  const b = md.withBodyFields(body, { 性别: '男' });
  check('⑥ 一行里 `|` 串两个字段时只改命中的那个', b.includes('- 身高：154cm | 性别：男') && b.includes('- 种族：普兽'), b);

  const c = md.withBodyFields(body, { 种族: '普兽', 身高: '154cm', 性别: '女' });
  check('⑥ 值没变 ⇒ 原样返回', c === body, c === body);

  const out = md.applyImportedEntity(note, { doc: body, properties: { 种族: '兽人' } });
  check('⑥ 写回整份笔记：只改字段那一段，frontmatter 与正文其他行不动',
    out.includes('- 种族：兽人') && out.includes('正文在下面。') && out.startsWith('---\ntags:\n    - 人物\n---\n'),
    out);
  check('⑥ 字段行没被当成两次（没有长出 `#正文：`）', !out.includes('#正文：'), null);
}

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exitCode = pass === results.length ? 0 : 1;
