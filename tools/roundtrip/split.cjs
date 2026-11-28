/** 灵框 · 散文本切块守卫（第一百五十五轮，2026-11-28）
 *
 *  守 `md-split.js`：别人的散文件（手打 txt）进来，第一步是**切块**，不是抽字段。
 *  判据用真实样本 + 两个合成反例：
 *    · 真实：`D:\Desktop\文本\已归档\` 那 8 个 txt（无辅助手打的原稿）
 *    · 合成：「英文冒号」与「一大段纯描述、没有任何属性行」—— 后者必须**成功**（层 0：一块正文），
 *      字段 0 条不算失败。
 *
 *  跑法：`node tools/roundtrip/split.cjs [原稿目录]`
 */

'use strict';

const fs = require('fs');
const path = require('path');
const sp = require('../../md-split.js');

const DEFAULT_DIR = 'D:\\Desktop\\文本\\已归档';
const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

const SYN_ASCII = `Name: Alice
Age: 30
Role: cartographer

She maps the coast beyond the wall.
`;
const SYN_DESCRIPT = `这个世界的大陆是完整的，中间没有海。人们沿着河流住在山脚下，山上有会发光的苔。
没有人见过海，所以海在他们的语言里是一个表示恐惧的词。
`;
const SYN_PARAS = `第一段：这里有一段完全不带属性的描述，讲的是城的形状。

第二段讲的是人，说话方式和上一段不一样，也没有冒号。

第三段只有一句话。
`;

/* ── 合成反例 ── */
{
  const r = sp.parseLoose(SYN_ASCII);
  check('① 英文冒号 + `Name: …` 也认成字段（2 条以上）', r.stats.fieldLines === 3, r.stats);
  check('① 英文冒号的块 kind = fields', r.blocks.some((b) => b.kind === 'fields'), r.blocks.map((b) => b.kind));

  const d = sp.parseLoose(SYN_DESCRIPT);
  check('② 一大段纯描述、没有空行 ⇒ 成功切成 1 块（层 0）', d.blocks.length === 1 && d.blocks[0].body.length > 40, d.stats);
  check('② 纯描述块 0 字段（不是失败）', d.stats.fieldLines === 0, d.stats);
  check('② 标题用首句自动生成', d.blocks[0].title.length > 0 && d.blocks[0].title.length <= 20, d.blocks[0].title);

  const p = sp.parseLoose(SYN_PARAS);
  check('③ 没有标题、但有空行 ⇒ 按自然段切 3 块', p.blocks.length === 3, p.blocks.map((b) => b.title));
}

/* ── 真实样本 ── */
if (!fs.existsSync(DEFAULT_DIR)) {
  console.log(`\n（跳过真实样本：${DEFAULT_DIR} 不存在）`);
} else {
  const read = (n) => fs.readFileSync(path.join(DEFAULT_DIR, n), 'utf8');

  const w1 = sp.parseLoose(read('第一世界.txt'));
  check('④ 第一世界.txt：切成 50+ 块（H1 大块 + 细分）', w1.blocks.length >= 50, w1.stats);
  const tl = w1.blocks.find((b) => /时间线/.test(b.title));
  check('④ 里面的「时间线」块被认成 timeline（不是 24 条字段）',
    !!tl && tl.kind === 'timeline' && tl.fields.length >= 20, tl && { kind: tl.kind, n: tl.fields.length });
  const badField = w1.blocks.flatMap((b) => b.fields).find((f) => /[。；]/.test(f.value));
  check('④ 没有把「一句散文带冒号」抽成字段', !badField, badField);

  const ppl = sp.parseLoose(read('人物集.txt'));
  const yan = ppl.blocks.find((b) => b.title === '夕颜');
  check('⑤ 人物集.txt：角色块抽到 8 条字段', !!yan && yan.fields.length === 8, yan && yan.fields.length);
  check('⑤ 角色块里读得出「种族=普兽」「身高=178cm」',
    !!yan && yan.fields.some((f) => f.key === '种族' && f.value === '普兽')
    && yan.fields.some((f) => f.key === '身高' && f.value === '178cm'), yan && yan.fields.slice(0, 3));
  check('⑤ 世界标题块（## 维斯莱特）单独成块、0 字段', ppl.blocks.some((b) => b.title === '维斯莱特' && !b.fields.length), null);

  const story = sp.parseLoose(read('故事.txt'));
  check('⑥ 故事.txt：「第一话」被认成 story 块、0 字段',
    story.blocks.some((b) => b.title === '第一话' && b.kind === 'story') && story.stats.fieldLines === 0, story.stats);

  const idea = sp.parseLoose(read('灵感.txt'));
  check('⑦ 灵感.txt：69 段纯散文、0 字段（不误抽）', idea.stats.fieldLines === 0 && idea.blocks.length > 50, idea.stats);

  const todo = sp.parseLoose(read('待办设定.txt'));
  check('⑧ 待办设定.txt：10 条待办、0 字段', todo.stats.fieldLines === 0 && todo.blocks.length >= 8, todo.stats);

  const w2 = sp.parseLoose(read('第二世界.txt'));
  check('⑨ 第二世界.txt：切出 20+ 块、有字段', w2.blocks.length >= 20 && w2.stats.fieldLines > 0, w2.stats);

  const w3 = sp.parseLoose(read('第三世界.txt'));
  check('⑩ 第三世界.txt：切出 10+ 块', w3.blocks.length >= 10, w3.stats);
}

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exitCode = pass === results.length ? 0 : 1;
