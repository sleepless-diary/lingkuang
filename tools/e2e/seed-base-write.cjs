/* 灵框 · 夹具：两层库（worldsBase=设定）+ 一个世界一条时间线一个节点
 *
 *  守「写盘也要认读法」：扫描按 `<vault>/设定/第一世界/…` 读，写盘也必须写回那里。
 *  第一百六十轮实测：旧 `nodePath()` 直接拼 VAULT_DIR，写到了 `<vault>/第一世界/…`
 *  —— 下一条 .md 变化触发的回扫（按 base 读）看不见它，界面上就是"节点写进去了但没了"。
 *
 *  用法：node tools/e2e/seed-base-write.cjs <vaultDir>
 */
const fs = require('fs');
const path = require('path');

const root = process.argv[2];
if (!root) { console.log('用法：node seed-base-write.cjs <vaultDir>'); process.exit(1); }
fs.rmSync(root, { recursive: true, force: true });

const ws = path.join(root, '设定', '第一世界');
const tl = path.join(ws, '主线');
fs.mkdirSync(path.join(tl, '事件'), { recursive: true });
fs.mkdirSync(path.join(root, '.lingkuang'), { recursive: true });
fs.writeFileSync(path.join(root, '.lingkuang', 'vault.json'), JSON.stringify({ worldsBase: '设定' }, null, 2));

fs.writeFileSync(path.join(tl, '事件', '第一件事.md'), `---
id: n1000000000001
title: 第一件事
year: 100
precision: year
type: world_event
---
#描述：
夹具里的第一件事

#正文：
写点什么

`, 'utf8');

/* 第二条世界（证明没把别的世界混进来） */
const ws2 = path.join(root, '设定', '第二世界');
fs.mkdirSync(path.join(ws2, '年表', '事件'), { recursive: true });
fs.writeFileSync(path.join(ws2, '年表', '事件', '另一件事.md'), `---
id: n1000000000002
title: 另一件事
year: 200
precision: year
type: world_event
---
#描述：
第二个世界

#正文：
另一条线

`, 'utf8');

console.log('seeded ' + root);
