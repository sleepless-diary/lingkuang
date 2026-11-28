/** 灵框 · 「计划 → 文件」守卫（第一百五十七轮，2026-11-28）
 *
 *  守 `md-import.js` 的 `materialize()`：把导入计划变成**灵框自己格式**的文件。
 *  四件事：① 时间线写成索引格式；② 条目写成实体文件（字段进 frontmatter、正文里摘掉那几行）；
 *  ③ 原件一字不改进 `_原始/`；④ 同一批文件重导**逐字节相同**（id 由 `世界|标题` 算）。
 *
 *  跑法：`node tools/roundtrip/import-write.cjs [原稿目录]`
 */

'use strict';

const fs = require('fs');
const path = require('path');
const imp = require('../../md-import.js');

const DEFAULT_DIR = 'D:\\Desktop\\文本\\已归档';
const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

if (!fs.existsSync(DEFAULT_DIR)) {
  console.log(`（跳过：${DEFAULT_DIR} 不存在）`);
  process.exitCode = 0;
} else {
  const names = ['第一世界.txt', '第二世界.txt', '第三世界.txt', '人物集.txt', '故事.txt', '灵感.txt', '待办设定.txt', '设定补遗.txt'];
  const files = names.map((n) => ({ name: n, text: fs.readFileSync(path.join(DEFAULT_DIR, n), 'utf8') }));
  const plan = imp.proposeImport(files).candidates[0].plan;
  const originals = files.map((f) => ({ world: '维斯莱特', name: f.name, text: f.text }));
  const outs = imp.materialize(plan, { originals });

  const byPath = Object.fromEntries(outs.map((o) => [o.relPath, o]));

  check('① 产出 121 个文件（110 条目 + 1 时间线 + 2 故事 + 8 原件）', outs.length === 121, outs.length);
  check('① 110 个实体文件', outs.filter((o) => o.kind === 'entity').length === 110, null);

  /* 时间线：索引格式 */
  const tl = byPath['维斯莱特/时间线.md'];
  const tlLines = tl ? tl.content.split('\n').filter((l) => /^-?\d+年：/.test(l)) : [];
  check('② 维斯莱特/时间线.md 里有 24 条 `年：事件`', tlLines.length === 24 && tlLines[0] === '80年：蚀兽出现', tlLines.slice(0, 3));

  /* 条目：字段进 frontmatter、正文里摘掉 */
  const yan = byPath['维斯莱特/_设定/设定/夕颜.md'];
  check('③ 夕颜 落成实体文件（frontmatter 有 id/name/type）',
    !!yan && /^id: imp-/m.test(yan.content) && /^name: 夕颜$/m.test(yan.content) && /^type: 设定$/m.test(yan.content),
    yan && yan.content.split('\n').slice(0, 6));
  check('③ 8 个字段进 frontmatter（种族=普兽、身高=178cm）',
    !!yan && /^种族: 普兽$/m.test(yan.content) && /^身高: 178cm$/m.test(yan.content), null);
  const yanBody = yan ? yan.content.split('#正文：')[1] || '' : '';
  check('③ 正文里**摘掉**了已变成字段的那几行（不留两个真相）',
    !/^种族：/m.test(yanBody) && !/^身高：/m.test(yanBody) && yanBody.includes('毛发主要为白色'), yanBody.slice(0, 40));

  /* 原件 */
  const orig = outs.filter((o) => o.kind === 'original');
  check('④ 8 份原件进 `_原始/`，内容逐字节等于源文件',
    orig.length === 8 && orig.every((o) => o.content === files.find((f) => f.name === path.basename(o.relPath)).text), orig.map((o) => o.relPath).slice(0, 2));

  /* 故事 */
  const stories = outs.filter((o) => o.kind === 'story').map((o) => o.relPath);
  check('⑤ 故事落在 `<世界>/故事/<作品>/`，不出现三层同名目录',
    stories.length === 2 && stories.every((p) => !/故事\/故事\/故事/.test(p)) && stories.some((p) => p.endsWith('第一话.md')), stories);

  /* 路径安全 */
  check('⑥ 没有路径跑出世界目录（无 `..` / 无绝对路径）',
    outs.every((o) => !o.relPath.includes('..') && !/^[a-zA-Z]:/.test(o.relPath) && !o.relPath.startsWith('/')), null);

  /* 确定性：重导逐字节相同 */
  const outs2 = imp.materialize(imp.proposeImport(files).candidates[0].plan, { originals });
  check('⑦ 同一批文件重导 ⇒ 逐字节相同（id 由 `世界|标题` 算）',
    JSON.stringify(outs) === JSON.stringify(outs2), null);

  /* id 唯一 */
  const ids = outs.filter((o) => o.kind === 'entity').map((o) => (o.content.match(/^id: (.+)$/m) || [])[1]);
  check('⑧ 110 个实体 id 互不相同', new Set(ids).size === ids.length, { n: ids.length, uniq: new Set(ids).size });

  /* 第二个候选（灵感/待办当条目）也能落成文件 */
  const plan2 = imp.proposeImport(files).candidates[1].plan;
  const outs3 = imp.materialize(plan2, { originals });
  check('⑨ 「也把灵感/待办当条目」同样能落成文件，且条目更多',
    outs3.filter((o) => o.kind === 'entity').length > 110, outs3.filter((o) => o.kind === 'entity').length);
}

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exitCode = pass === results.length ? 0 : 1;
