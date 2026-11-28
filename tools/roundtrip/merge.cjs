/** 灵框 · 合并写盘守卫（第一百四十八轮，2026-11-28）
 *
 *  守 `md-doc.js` 的 `applyNodeMd` / `applyEntityMd`：**写盘只许动该动的那一处**。
 *
 *  为什么这条比"往返一致"还要紧：往返守卫测的是"打开再保存不变"，而这里是"**改了东西之后**
 *  也只变那一处"。用户会在 Obsidian 里往同一份 .md 里加自己的小节、tags、说明文字 ——
 *  灵框改一个字段就把他那一节抹掉，是比"格式化"严重得多的数据损失。
 *
 *  另有一条：**没变就不写**。`apply*Md` 返回原文时必须与原文逐字节相同，调用方据此跳过写盘
 *  （省 mtime 抖动 → vault watcher 不自激 → 不回扫自激）。
 *
 *  跑法：`node tools/roundtrip/merge.cjs`（纯 Node，不用起应用）
 */

'use strict';

const md = require('../../md-doc.js');

const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}
const L = (s) => s.split(/\r\n|\n|\r/);
function changedLines(a, b) {
  const x = L(a), y = L(b);
  let n = 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) n++;
  return n;
}
function diffOf(a, b) {
  const x = L(a), y = L(b);
  const out = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push([i + 1, x[i], y[i]]);
  return out;
}

/* ── 夹具：一份"用户在 Obsidian 里也写东西"的实体文件 ──
   ⚠️ 用户自己加的内容放在 `#正文：` **之前**（`#备注：` 段）：灵框只认 `#描述：` / `#正文：` / `#演变：`
   三个段，`#正文：` 之后就整段都是正文（`mdToEntity` 的口径），所以"作者的私货"要放在它前面才不被吃进正文。 */
const ENTITY = [
  '---',
  'id: e1',
  'name: 芙兰',
  'type: 角色',
  'tags:',
  '    - 人物',
  '    - 第一世界',
  '发色: 银白',
  '---',
  '#备注：',
  '（用户自己在 Obsidian 里加的一节，灵框不该动）',
  '',
  '#正文：',
  '旧都陷落后的第三年，她第一次出现在石桥上。',
  '',
  '| 年份 | 事件 |',
  '| --- | --- |',
  '| 312 | 王国建立 |',
  '',
].join('\n');

const NODE = [
  '---',
  'id: n1',
  'title: 王国的建立',
  'year: 312',
  'precision: year',
  'type: world_event',
  '地点: 启源大陆',
  'tags:',
  '    - 事件',
  '---',
  '#描述：',
  '旧都陷落后的第三年，第一块基石落地。',
  '',
  '#正文：',
  '王国在灰烬上建立起来。',
  '',
].join('\n');

const entObj = (over) => ({
  id: 'e1', name: '芙兰', typeId: '角色',
  properties: { 发色: '银白' },
  doc: '旧都陷落后的第三年，她第一次出现在石桥上。\n\n| 年份 | 事件 |\n| --- | --- |\n| 312 | 王国建立 |',
  ...over,
});
const nodeObj = (over) => ({
  id: 'n1', title: '王国的建立', year: 312, precision: 'year', type: 'world_event',
  properties: { 地点: '启源大陆' },
  desc: '旧都陷落后的第三年，第一块基石落地。',
  doc: '王国在灰烬上建立起来。',
  ...over,
});

/* ── ① 没变就不写 ── */
{
  const out = md.applyEntityMd(ENTITY, entObj(), '角色');
  check('① 实体：什么都没改 ⇒ 返回原文（逐字节）', out === ENTITY, diffOf(ENTITY, out));
  const out2 = md.applyNodeMd(NODE, nodeObj());
  check('① 节点：什么都没改 ⇒ 返回原文（逐字节）', out2 === NODE, diffOf(NODE, out2));
}

/* ── ② 改一个字段：只动那一行，tags 与"作者注"都在 ── */
{
  const out = md.applyEntityMd(ENTITY, entObj({ properties: { 发色: '墨黑' } }), '角色');
  const d = diffOf(ENTITY, out);
  check('② 实体改一个字段 ⇒ 恰好 1 行变化', d.length === 1, d);
  check('② 那一行就是发色', d[0] && /发色/.test(String(d[0][2])) && /墨黑/.test(String(d[0][2])), d[0]);
  check('② tags 与用户自加的 `#备注：` 一节都还在', out.includes('    - 第一世界') && out.includes('灵框不该动'), out.length);
}

/* ── ③ 改正文：只动 `#正文：` 段里的内容，`#备注：` 那一节原样 ── */
{
  const out = md.applyEntityMd(ENTITY, entObj({ doc: '改写后的正文。' }), '角色');
  check('③ 改正文后新内容在', out.includes('改写后的正文。'), null);
  check('③ 用户自己加的 `#备注：` 一节仍在、一字未动', out.includes('（用户自己在 Obsidian 里加的一节，灵框不该动）'), null);
  check('③ frontmatter 一行没动（tags / 发色 / id 都在）', out.startsWith(ENTITY.slice(0, ENTITY.indexOf('#正文：'))), null);
}

/* ── ④ 删一个字段：那一行消失，tags 留着 ── */
{
  const out = md.applyEntityMd(ENTITY, entObj({ properties: {} }), '角色');
  check('④ 删字段 ⇒ 发色那行没了', !/^发色:/m.test(out), out.split('\n').slice(0, 9));
  check('④ tags 还在（不属于灵框的键永不删）', /^tags:/m.test(out) && out.includes('    - 人物'), null);
}

/* ── ⑤ 新建（空原文）：结构完整、能再读回来 ── */
{
  const fresh = md.applyEntityMd('', entObj(), '角色');
  check('⑤ 从零建：有 frontmatter + `#正文：`', /^---\n/.test(fresh) && fresh.includes('#正文：'), fresh.slice(0, 40));
}

/* ── ⑥ CRLF：编辑一个键，文件仍是 CRLF ── */
{
  const crlf = ENTITY.replace(/\n/g, '\r\n');
  const out = md.applyEntityMd(crlf, entObj({ properties: { 发色: '墨黑' } }), '角色');
  check('⑥ CRLF 文件：改字段后仍然是 CRLF、只变那一行',
    !/[^\r]\n/.test(out.replace(/\r\n/g, '')) && changedLines(crlf, out) === 1, changedLines(crlf, out));
}

/* ── ⑦ 节点：改描述只动 `#描述：` 段；frontmatter 的 tags 保留 ── */
{
  const out = md.applyNodeMd(NODE, nodeObj({ desc: '新的描述。' }));
  check('⑦ 节点改描述：新描述在、正文段没动', out.includes('新的描述。') && out.includes('#正文：\n王国在灰烬上建立起来。'), null);
  check('⑦ 节点 tags 还在', out.includes('    - 事件'), null);
  const same = md.applyNodeMd(NODE, nodeObj());
  check('⑦ 节点未改 ⇒ 原文', same === NODE, diffOf(NODE, same));
}

/* ── ⑧ 演变的 `#演变：` 段（**实体才有**）：加一帧只多这一段，正文不动 ── */
{
  const withFrame = entObj({ frames: [{ nodeId: 'n1', world: '测试', tlId: 't1', patch: { name: '新名' } }] });
  const out = md.applyEntityMd(ENTITY, withFrame, '角色');
  check('⑧ 加一帧 ⇒ 出现 `#演变：` 与 json 围栏', out.includes('#演变：') && out.includes('```json'), out.slice(-60));
  check('⑧ 正文与 `#备注：` 原样', out.includes('#正文：\n旧都陷落后的第三年') && out.includes('灵框不该动'), null);
  const back = md.applyEntityMd(out, entObj({ frames: [] }), '角色');
  check('⑧ 帧清空 ⇒ `#演变：` 段被删掉、其余回到原文', !back.includes('#演变：') && back === ENTITY, diffOf(ENTITY, back));
}

/* ── ⑨ 解析失败的演变段：原样保留（绝不把历史写没） ── */
{
  const broken = ENTITY + '#演变：\n```json\n{ 这不是合法 JSON\n```\n';
  const e = { _framesBroken: true, _framesRaw: '```json\n{ 这不是合法 JSON\n```' };
  const out = md.applyEntityMd(broken, entObj({ ...e, desc: '', doc: '改了正文' }), '角色');
  check('⑨ 演变段坏了 ⇒ 改别的字段时那段原样保留', out.includes('{ 这不是合法 JSON'), out.slice(-80));
}

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exitCode = pass === results.length ? 0 : 1;
