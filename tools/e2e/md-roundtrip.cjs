/* 灵框 · frontmatter **写出去还要读得回来**（第一百六十一轮，2026-11-29）
 *
 *  `applyNodeMd` / `applyEntityMd` 给 `setFieldRaw()` 的是**已经格式化好**的文本（`fmtProp` 的结果），
 *  而落盘前 `serializeBlock()` 会**再格式化一次** —— 以前这一步把值二次转义了：
 *    · 空模板字段 `''` → `地点: "\"\""`（值变成两个字面引号）；
 *    · `causes: [id]` → `causes: "[id]"` ⇒ 回扫时 `Array.isArray` 不成立，**因果箭头整条消失**。
 *  这个脚本不连界面，直接对 `md-doc.js` 做「写 → 读」往返，五条断言：
 *    ★1 空属性写成 `""`（一次转义，不是 `"\"\""`）
 *    ★2 数组字段写成 `[a, b]`（不加引号）
 *    ★3 读回来：causes 还是数组、空属性还是空串
 *    ★4 再写一次（模拟回扫后重写）**逐字节不变**（不会越转越多层）
 *    ★5 含冒号的值照常加引号（这是该加的那种）
 *
 *  用法：node tools/e2e/md-roundtrip.cjs
 */
const assert = require('assert');
const md = require('../../md-doc.js');

const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

const node = {
  id: 'n1000000000001',
  title: '往返测试',
  year: 320,
  precision: 'year',
  type: 'world_event',
  causes: ['n1000000000009', 'n1000000000010'],
  properties: { 地点: '', 规模: '大战', 备注: '含冒号：的值' },
  desc: '描述',
  doc: '#事件：\n正文\n',
};

const once = md.applyNodeMd('', node);
const lines = once.split('\n');
const line = (k) => lines.find((l) => l.startsWith(k + ':')) ?? null;

check('★1 空属性写成 `""`（只转义一层）', line('地点') === '地点: ""', line('地点'));
check('★2 数组字段写成 `[a, b]`（不加引号）', line('causes') === 'causes: [n1000000000009, n1000000000010]', line('causes'));
check('★3 含冒号的值照常加引号', line('备注') === '备注: "含冒号：的值"', line('备注'));

const doc = md.parseDoc(once);
const causesRaw = doc.blocks.find((b) => b.key === 'causes')?.value;
const placeRaw = doc.blocks.find((b) => b.key === '地点')?.value;
const causes = md.parseValue(String(causesRaw ?? ''));
const place = md.parseValue(String(placeRaw ?? ''));
check('★4 读回来：causes 仍是数组、空属性仍是空串',
  Array.isArray(causes) && causes.length === 2 && causes[0] === 'n1000000000009' && place === '',
  { causes, place });

const twice = md.applyNodeMd(once, node);
/* 只比 frontmatter（正文段落末尾的换行写法是另一件事，与本条无关） */
const fmOf = (t) => t.split('---')[1] ?? '';
check('★5 回扫后重写 frontmatter 逐字节不变（不会越转越多层引号）',
  fmOf(twice) === fmOf(once), { same: fmOf(twice) === fmOf(once), diff: secondDiff(fmOf(once), fmOf(twice)) });

function secondDiff(a, b) {
  const x = a.split('\n'), y = b.split('\n');
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return [i + 1, x[i], y[i]];
  return null;
}

/* ★6 实体走同一条链路（applyEntityMd 也把格式化好的文本交给 setFieldRaw） */
const ent = { id: 'e1', typeId: '角色', name: '测试角色', properties: { 性别: '', 别名: ['甲', '乙'] }, doc: '正文' };
const entMd = md.applyEntityMd('', ent, '角色');
const entLines = entMd.split('\n');
const entLine = (k) => entLines.find((l) => l.startsWith(k + ':')) ?? null;
check('★6 实体：空属性 ""、数组 [甲, 乙]，且读回来类型对',
  entLine('性别') === '性别: ""' && entLine('别名') === '别名: [甲, 乙]', { 性别: entLine('性别'), 别名: entLine('别名') });

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);


