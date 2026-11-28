/* 前置：造一个**索引模式**的世界（第一百四十九轮）——时间线不是一堆节点文件，而是世界根上的一份
   `时间线.md`，一行一条。用户的真实库（`设定/第一世界/时间线.md`）就是这个形状。
   用法：`node tools/e2e/seed-index-timeline.cjs`（只认 LINGKUANG_VAULT，不碰别的） */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const WS = '测试世界观';
if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

/* 清干净：只清这个测试世界（别的世界不动） */
fs.rmSync(path.join(VAULT, WS), { recursive: true, force: true });
fs.mkdirSync(path.join(VAULT, WS), { recursive: true });

/* 索引：4 条 —— 一条早、一条中、一条区间、一条重节点（行末带双链） */
fs.writeFileSync(path.join(VAULT, WS, '时间线.md'), `---
tags:
    - 历史
    - 测试世界观
---
# 时间线

80年：蚀兽出现
312年：王国的建立
870—913年：白色国王
1264年：[[第二次蚀渊入侵]]
`, 'utf8');

/* 一个实体：让这个世界除了时间线之外还有东西（顺带证明 `_设定` 不会被当成时间线） */
const entDir = path.join(VAULT, WS, '_设定', '角色');
fs.mkdirSync(entDir, { recursive: true });
fs.writeFileSync(path.join(entDir, '银发少女.md'), `---
id: e-ix-1
name: 银发少女
type: 角色
发色: 银白
---
#正文：
索引模式里的一个实体。
`, 'utf8');

/* 重节点的详情页：索引里 `1264年：[[第二次蚀渊入侵]]` 指的就是它。
   ⚠️ 故意写成**用户自己的散文**（没有 frontmatter id、没有 `#正文：` 段）：
   这是"行末链接指过去的那份笔记"最常见的形状，重节点必须能读它、也能把改过的正文写回去。 */
fs.writeFileSync(path.join(VAULT, WS, '第二次蚀渊入侵.md'), `# 第二次蚀渊入侵

1264 年，蚀渊从北方裂口涌出。

## 后果

- 三座城被吞
- 北境的哨所全部失联
`, 'utf8');

console.log('已播种索引模式世界：');
console.log('  ' + path.join(VAULT, WS, '时间线.md') + '（4 条：轻节点 ×2 + 区间 ×1 + 重节点 ×1）');
console.log('  ' + path.join(VAULT, WS, '第二次蚀渊入侵.md') + '（重节点的详情页，纯散文）');
console.log('  ' + path.join(entDir, '银发少女.md'));
