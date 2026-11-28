/* 前置：造一个**两层结构**的库（第一百五十二轮）—— 世界不在 vault 顶层，而在 `设定/` 下面：
 *
 *   vault/.lingkuang/vault.json      { "worldsBase": "设定" }
 *   vault/设定/第一世界/时间线.md
 *   vault/设定/第一世界/历史/第二次蚀渊入侵.md
 *   vault/设定/第二世界/时间线.md
 *   vault/整理/第一世界/索引.md       ← 平行树（索引笔记），**不该**被读成世界
 *
 *  用法：`node tools/e2e/seed-worlds-base.cjs`（只认 LINGKUANG_VAULT） */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

/* 只清这几处，别动别的 */
for (const rel of ['.lingkuang', '设定', '整理']) {
  fs.rmSync(path.join(VAULT, rel), { recursive: true, force: true });
}

/* 读法配置 */
fs.mkdirSync(path.join(VAULT, '.lingkuang'), { recursive: true });
fs.writeFileSync(path.join(VAULT, '.lingkuang', 'vault.json'), JSON.stringify({ worldsBase: '设定' }, null, 2) + '\n', 'utf8');

/* 第一世界：一条时间线（索引模式）+ 一个分类目录 */
fs.mkdirSync(path.join(VAULT, '设定', '第一世界', '历史'), { recursive: true });
fs.writeFileSync(path.join(VAULT, '设定', '第一世界', '时间线.md'), `---
tags:
    - 历史
---
# 时间线

80年：蚀兽出现
312年：王国的建立
1264年：[[第二次蚀渊入侵]]
`, 'utf8');
fs.writeFileSync(path.join(VAULT, '设定', '第一世界', '历史', '第二次蚀渊入侵.md'), `---
tags:
    - 历史
---
# 第二次蚀渊入侵

1264 年，蚀渊从北方裂口涌出。
`, 'utf8');

/* 第二世界：只有一条时间线，证明"世界"不是写死的 */
fs.mkdirSync(path.join(VAULT, '设定', '第二世界'), { recursive: true });
fs.writeFileSync(path.join(VAULT, '设定', '第二世界', '时间线.md'), `# 时间线

2053年：幻灵域开端
`, 'utf8');

/* 平行树：整理/ 是索引笔记，不该被读成世界 */
fs.mkdirSync(path.join(VAULT, '整理', '第一世界'), { recursive: true });
fs.writeFileSync(path.join(VAULT, '整理', '第一世界', '索引.md'), `# 第一世界 · 索引

- [[设定/第一世界/历史/第二次蚀渊入侵|第二次蚀渊入侵]]
`, 'utf8');

console.log('已播种两层库：worldsBase=设定');
console.log('  世界：第一世界（时间线 3 条 + 历史 1 条）、第二世界（时间线 1 条）');
console.log('  干扰：整理/第一世界/索引.md（不该变成世界）');
