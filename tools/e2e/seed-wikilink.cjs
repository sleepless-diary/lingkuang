/* 前置：给「测试世界观」播一套最小库，用来验证正文里的 `[[双链]]` 提案与红链。
   为什么用文件式播种：双链的作用域是**当前世界**，而世界里的条目就是 vault 里的 .md
   （文件为源）。直接写文件比点一串界面更确定，也顺带覆盖扫描路径。

   跑法（先播种、再起应用、再跑 wikilink.cjs）：
     node tools/e2e/seed-wikilink.cjs
     → 起应用（LINGKUANG_VAULT / LINGKUANG_TEST_DATA 指向同一套夹具）
     → LK_CDP_PORT=NNNN node tools/e2e/wikilink.cjs
*/
const fs = require('fs');
const path = require('path');
const DATA = process.env.LINGKUANG_TEST_DATA;
const VAULT = process.env.LINGKUANG_VAULT;
const WS = '测试世界观';
if (!DATA || !VAULT) { console.log('FAIL 需要 LINGKUANG_TEST_DATA / LINGKUANG_VAULT'); process.exit(1); }

/* 先清账：上一轮留下的实体/节点会被回扫捞回来（文件为源），断言就随机了 */
fs.rmSync(path.join(VAULT, WS, '_设定'), { recursive: true, force: true });
fs.rmSync(path.join(VAULT, WS, '主线'), { recursive: true, force: true });

function put(rel, text) {
  const p = path.join(VAULT, WS, rel.split('/').join(path.sep));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

put('_设定/角色/艾拉.md', `---
id: e-wl-1
name: 艾拉
type: 角色
---
#正文：
她来自 [[维斯莱特]]。
`);
put('_设定/地点/维斯莱特.md', `---
id: e-wl-2
name: 维斯莱特
type: 地点
---
#正文：
这个世界的名字。
`);
put('主线/事件/开局.md', `---
id: n-wl-1
title: 开局
year: 100
precision: year
type: world_event
---
#正文：
一切从这里开始。
`);

/* 数据文件里只要有这个世界（名字 / 类型模板）；条目本身由回扫从文件里长出来 */
const d = JSON.parse(fs.readFileSync(DATA, 'utf8'));
d.worldsets = d.worldsets || {};
if (!d.worldsets[WS]) {
  d.worldsets[WS] = {
    name: WS,
    order: [],
    timelines: {},
    entities: {},
    entityTypes: {
      '角色': { id: '角色', name: '角色', fields: [] },
      '地点': { id: '地点', name: '地点', fields: [] },
    },
  };
}
fs.writeFileSync(DATA, JSON.stringify(d, null, 2), 'utf8');
console.log('seeded', WS, '→', path.join(VAULT, WS));
