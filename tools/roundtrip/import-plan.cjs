/** 灵框 · 「这堆文件该怎么读」守卫（第一百五十六轮，2026-11-28）
 *
 *  守 `md-import.js` 的三步：`classifyFile` → `proposeImport` → `applyProfile`。
 *  真实样本还是那 8 份手打原稿；合成反例盯住两件事：
 *    · 英文冒号的条目集要能读成条目；
 *    · **"一整段描述就是我的世界观"必须能进来**（不能被当成灵感桶丢掉）。
 *
 *  跑法：`node tools/roundtrip/import-plan.cjs [原稿目录]`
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

/* ── 合成反例 ── */
{
  const ascii = [
    { name: 'party.txt', text: '## The Marches\n\n# Alice\nName: Alice\nAge: 30\nRole: cartographer\n\n# Bob\nName: Bob\nAge: 41\nRole: smith\n\n# Cara\nName: Cara\nAge: 22\nRole: scout\n' },
  ];
  const c = imp.classifyFile('party.txt', ascii[0].text);
  check('① 英文冒号 + `##` 包 `#` ⇒ 认成条目集，世界名取容器', c.kind === 'entries' && c.worldName === 'The Marches', { kind: c.kind, world: c.worldName });

  const onePara = [{ name: '我的世界.txt', text: '这个世界的大陆是完整的，中间没有海。人们沿着河流住在山脚下，山上有会发光的苔。没有人见过海。\n' }];
  const p = imp.proposeImport(onePara);
  const plan = p.candidates[0].plan;
  check('② 一整段描述 = 一个世界（不是灵感桶）', plan.counts.worlds === 1 && plan.counts.entries === 1, plan.counts);
  check('② 世界名用文件名兜底', plan.worlds[0].name === '我的世界', plan.worlds[0].name);

  const para3 = [{ name: 'world.txt', text: '第一段讲地形和气候，没有属性行。\n\n第二段讲人和他们的习惯。\n\n第三段讲一件很久以前的事。\n' }];
  const plan3 = imp.proposeImport(para3).candidates[0].plan;
  check('③ 三段的纯描述 ⇒ 一个世界、三条（每段一条）', plan3.counts.worlds === 1 && plan3.counts.entries === 3, plan3.counts);
}

/* ── 真实样本 ── */
if (!fs.existsSync(DEFAULT_DIR)) {
  console.log(`\n（跳过真实样本：${DEFAULT_DIR} 不存在）`);
} else {
  const names = ['第一世界.txt', '第二世界.txt', '第三世界.txt', '人物集.txt', '故事.txt', '灵感.txt', '待办设定.txt', '设定补遗.txt'];
  const files = names.map((n) => ({ name: n, text: fs.readFileSync(path.join(DEFAULT_DIR, n), 'utf8') }));

  const cls = Object.fromEntries(names.map((n) => [n, imp.classifyFile(n, files.find((f) => f.name === n).text)]));
  check('④ 第一世界/人物集 归到同一个世界「维斯莱特」',
    cls['第一世界.txt'].worldName === '维斯莱特' && cls['人物集.txt'].worldName === '维斯莱特',
    { a: cls['第一世界.txt'].worldName, b: cls['人物集.txt'].worldName });
  check('⑤ 故事.txt 认成 story、灵感/待办 认成 bucket',
    cls['故事.txt'].kind === 'story' && cls['灵感.txt'].kind === 'bucket' && cls['待办设定.txt'].kind === 'bucket',
    { story: cls['故事.txt'].kind, idea: cls['灵感.txt'].kind, todo: cls['待办设定.txt'].kind });

  const p = imp.proposeImport(files);
  const plan = p.candidates[0].plan;
  check('⑥ 默认读法：5 个世界 / 110 条设定 / 24 条时间线 / 2 段故事',
    plan.counts.worlds === 5 && plan.counts.entries === 110 && plan.counts.timeline === 24 && plan.counts.story === 2,
    plan.counts);
  const w = plan.worlds.find((x) => x.name === '维斯莱特');
  check('⑦ 维斯莱特里有 24 条时间线（第一世界那块），首条 80 年',
    !!w && w.timeline.length === 24 && w.timeline[0].year === 80 && w.timeline[0].title === '蚀兽出现',
    w && w.timeline.slice(0, 2));
  check('⑧ 维斯莱特里有 67 条设定（第一世界 55 + 人物集 12）', !!w && w.entries.length === 67, w && w.entries.length);
  const story = plan.worlds.find((x) => x.name === '故事');
  check('⑨ 故事世界里有「主线」「第一话」两段', !!story && story.story.length === 2
    && story.story.some((s) => s.title === '主线') && story.story.some((s) => s.title === '第一话'), story && story.story.map((s) => s.title));

  check('⑩ 默认读法**不含**灵感/待办（不硬塞进设定库）',
    !plan.worlds.some((x) => x.name === '灵感' || x.name === '待办设定'), plan.worlds.map((x) => x.name));
  check('⑪ 第二个候选「把灵感/待办也当条目」存在，且世界数变多',
    p.candidates.length === 2 && p.candidates[1].plan.counts.worlds > plan.counts.worlds,
    p.candidates.map((c) => c.label));

  /* profile 记住上一次：复算结果必须与候选给的一致 */
  const again = imp.applyProfile(files, p.candidates[0].profile);
  check('⑫ 用 profile 复算 = 候选预览（同样的数）',
    again.counts.worlds === plan.counts.worlds && again.counts.entries === plan.counts.entries
    && again.counts.timeline === plan.counts.timeline, again.counts);
  const again2 = imp.applyProfile(files, p.candidates[1].profile);
  check('⑬ 第二个候选也能被 profile 复算', again2.counts.worlds === p.candidates[1].plan.counts.worlds, again2.counts);
}

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exitCode = pass === results.length ? 0 : 1;
