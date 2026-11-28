/* 前置：造一个**别人的 Obsidian 库**（第一百五十一轮）—— 这是用户真实库的形状：
 *
 *   测试世界观/
 *     时间线.md                 ← 一行一条（索引模式）
 *     历史/第二次蚀渊入侵.md     ← 普通笔记（没有 id、没有 #正文： 段），是分类目录里的条目
 *     地理/启源大陆.md           ← 同上
 *
 *  要守住的两件事：① `历史/`、`地理/` **不许**被当成时间线；② 它们是设定条目，改正文写回原文件。
 *  用法：`node tools/e2e/seed-import-vault.cjs`（只认 LINGKUANG_VAULT） */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
const WS = '测试世界观';
if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

fs.rmSync(path.join(VAULT, WS), { recursive: true, force: true });
fs.mkdirSync(path.join(VAULT, WS), { recursive: true });

/* ① 时间线索引：3 条，其中一条指向分类目录里的笔记 */
fs.writeFileSync(path.join(VAULT, WS, '时间线.md'), `---
tags:
    - 历史
---
# 时间线

80年：蚀兽出现
870—913年：白色国王
1264年：[[第二次蚀渊入侵]]
`, 'utf8');

/* ② 分类目录 `历史/`：普通笔记（没有 frontmatter id，正文是散文）
   ⚠️ 正文里故意放两行 `- 键：值` —— 用户库里 123 个文件是这么写字段的（853 行），
   导入时要把它们读进属性面板（只读，不写回）。 */
const hist = path.join(VAULT, WS, '历史');
fs.mkdirSync(hist, { recursive: true });
fs.writeFileSync(path.join(hist, '第二次蚀渊入侵.md'), `---
tags:
    - 历史
    - 第一世界
---
# 第二次蚀渊入侵

- 阵营：星之国
- 规模：三城

1264 年，蚀渊从北方裂口涌出。

## 后果

- 三座城被吞
`, 'utf8');

/* ③ 分类目录 `地理/`：同上 */
const geo = path.join(VAULT, WS, '地理');
fs.mkdirSync(geo, { recursive: true });
fs.writeFileSync(path.join(geo, '启源大陆.md'), `---
tags:
    - 地理
---
# 启源大陆

兽人的三块大陆之一。
`, 'utf8');

/* ④ **再往下一层**的分类目录（第一百五十四轮）：`历史/战役/…`
   只收一层的话，这种笔记在设定库里根本不存在。 */
const war = path.join(hist, '战役');
fs.mkdirSync(war, { recursive: true });
fs.writeFileSync(path.join(war, '白色国王之战.md'), `# 白色国王之战

870 年，白色国王在内陆打了三年。
`, 'utf8');

console.log('已播种「别人的库」：');
console.log('  ' + path.join(VAULT, WS, '时间线.md') + '（3 条，末条指向 历史/第二次蚀渊入侵.md）');
console.log('  ' + path.join(hist, '第二次蚀渊入侵.md'));
console.log('  ' + path.join(war, '白色国王之战.md') + '（分类目录再往下一层）');
console.log('  ' + path.join(geo, '启源大陆.md'));
