/* 前置：造一个两层库，但**故意不写读法配置**（第一百五十三轮）——
 *  用来验证「灵框启动时会不会问：这个库该怎么读」。
 *
 *   vault/设定/第一世界/时间线.md
 *   vault/设定/第一世界/历史/第二次蚀渊入侵.md
 *   vault/设定/第二世界/时间线.md
 *   （没有 .lingkuang/vault.json）
 *
 *  用法：`node tools/e2e/seed-import-offer.cjs` */
const fs = require('fs');
const path = require('path');

const VAULT = process.env.LINGKUANG_VAULT;
if (!VAULT) { console.log('FAIL 需要 LINGKUANG_VAULT'); process.exit(1); }

for (const rel of ['.lingkuang', '设定', '整理']) {
  fs.rmSync(path.join(VAULT, rel), { recursive: true, force: true });
}

fs.mkdirSync(path.join(VAULT, '设定', '第一世界', '历史'), { recursive: true });
fs.writeFileSync(path.join(VAULT, '设定', '第一世界', '时间线.md'), `# 时间线

80年：蚀兽出现
312年：王国的建立
`, 'utf8');
fs.writeFileSync(path.join(VAULT, '设定', '第一世界', '历史', '第二次蚀渊入侵.md'), `# 第二次蚀渊入侵

1264 年，蚀渊从北方裂口涌出。
`, 'utf8');
fs.mkdirSync(path.join(VAULT, '设定', '第二世界'), { recursive: true });
fs.writeFileSync(path.join(VAULT, '设定', '第二世界', '时间线.md'), `# 时间线

2053年：幻灵域开端
`, 'utf8');

console.log('已播种两层库（**没有** .lingkuang/vault.json）：设定/{第一世界,第二世界}');
