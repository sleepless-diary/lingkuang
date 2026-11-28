/* 前置：给「正文档 = Markdown 源码 + 预览」（第一百四十六轮）造一份**内容形状刁钻**的正文。
 *
 *  为什么要这些形状：这一轮的核心承诺是「打开再保存，没打字就逐字节不变」。能打破它的东西
 *  恰好是 Obsidian 库里最常见的那几样 —— **表格**、`[[双链]]`、列表、行内代码、空行分隔的段落。
 *  所以种子正文里每样都放一份；守卫改一个字的代价必须只是那一个字。
 *
 *  用法（全新目录也行：vault 是启动时的源，播完再起应用就能扫出来）：
 *    $env:LINGKUANG_VAULT="...\vault"; $env:LINGKUANG_TEST_DATA="...\worldbuilding.json"
 *    node tools\e2e\seed-md-editor.cjs
 */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const WS = '测试世界观';
const TL = '主线';
const KIND = '事件';
if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

/* ⚠️ 清干净：上一轮的 `_设定` / 主线 会跟这一份撞成两份（同 id 两份的赢家看 readdir 顺序） */
fs.rmSync(path.join(VAULT, WS, '_设定'), { recursive: true, force: true });
fs.rmSync(path.join(VAULT, WS, TL), { recursive: true, force: true });

const BODY = [
  '旧都陷落后的第三年，她第一次出现在石桥上。',
  '',
  '| 年份 | 事件 |',
  '| --- | --- |',
  '| 312 | 王国建立 |',
  '| 313 | 雪落 |',
  '',
  '她认得 [[星言]]，但不认得 [[芙兰]]。',
  '',
  '- 第一',
  '- 第二',
  '',
  '行内代码 `like_this` 与强调 **不该被改写**。',
].join('\n');

const entDir = path.join(VAULT, WS, '_设定', '角色');
fs.mkdirSync(entDir, { recursive: true });
/* ① 主夹具：**在 Obsidian 里也会被写东西**的那种文件 —— frontmatter 里有 4 空格缩进的 tags、
   正文前面有用户自己加的 `#备注：` 一节。灵框改一个字段不该动它们（`npm run guard:merge` 的线上版）。 */
fs.writeFileSync(path.join(entDir, '银发少女.md'), `---
id: e-md-1
name: 银发少女
type: 角色
tags:
    - 人物
    - 第一世界
发色: 银白
---
#备注：
（用户自己在 Obsidian 里加的一节，灵框不该动）

#正文：
${BODY}
`, 'utf8');

/* 第二条：用来验「换条目之后正文不串文档」 */
fs.writeFileSync(path.join(entDir, '另一个.md'), `---
id: e-md-2
name: 另一个
type: 角色
发色: 墨黑
---
#正文：
这是另一个条目的正文，只属于它自己。
`, 'utf8');

/* 一个时间线节点：设定库的「节点」那一类也要能开正文框 */
const nodeDir = path.join(VAULT, WS, TL, KIND);
fs.mkdirSync(nodeDir, { recursive: true });
fs.writeFileSync(path.join(nodeDir, '王国的建立.md'), `---
id: n-md-1
title: 王国的建立
year: 312
precision: year
type: world_event
---
#描述：
旧都陷落后的第三年，第一块基石落地。

#正文：
王国在灰烬上建立起来。
`, 'utf8');

console.log('已播种：');
console.log('  ' + path.join(entDir, '银发少女.md'));
console.log('  ' + path.join(entDir, '另一个.md'));
console.log('  ' + path.join(nodeDir, '王国的建立.md'));
