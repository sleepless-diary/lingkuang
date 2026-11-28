/* 灵框 · 清理示例世界（第一百六十轮）
 *
 *  背景：第一百五十九轮之前「先看看示例世界」会每点一次造一个 `示例 · 白石大陆 N`，
 *  真机库里堆了 12 个。用户 2026-11-28 同意清掉。
 *
 *  纪律：
 *    · **只动名字匹配 `示例 · 白石大陆*` 的顶层目录**，别的一律不碰；
 *    · 删除 = **移进 `<vault>/.trash/` + 登记 index.json**（与应用内删除同一条路，回收站可恢复）；
 *    · 默认只打印要做什么（dry-run），加 `--apply` 才真的移。
 *
 *  用法：
 *    node tools/repair/trash-sample-worlds.cjs "<vaultDir>"            # 预览
 *    node tools/repair/trash-sample-worlds.cjs "<vaultDir>" --apply    # 真移
 */
const fs = require('fs');
const path = require('path');

const vault = process.argv[2];
const apply = process.argv.includes('--apply');
if (!vault) { console.log('用法：node trash-sample-worlds.cjs <vaultDir> [--apply]'); process.exit(1); }
if (!fs.existsSync(vault)) { console.log('FAIL vault 不存在：' + vault); process.exit(1); }

/* 读法（`worldsBase`）：世界可能在 `<vault>/<base>/` 下，也可能就在顶层 */
function readBase(v) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(v, '.lingkuang', 'vault.json'), 'utf8'));
    const b = String((j && j.worldsBase) || '').replace(/\\/g, '/').trim();
    if (!b || b.startsWith('/') || /^[a-zA-Z]:/.test(b) || b.split('/').includes('..')) return '';
    return b;
  } catch { return ''; }
}
const base = readBase(vault);
const worldsDir = base ? path.join(vault, ...base.split('/')) : vault;

const TRASH = path.join(vault, '.trash');
const INDEX = path.join(TRASH, 'index.json');
const readIndex = () => { try { const a = JSON.parse(fs.readFileSync(INDEX, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };

const targets = fs.readdirSync(worldsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^示例 · 白石大陆( \d+)?$/.test(d.name))
  .map((d) => d.name)
  .sort();

if (!targets.length) { console.log('没有要清的示例世界（读法：' + (base || '顶层') + '）'); process.exit(0); }

let files = 0;
for (const t of targets) {
  const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) e.isDirectory() ? walk(path.join(p, e.name)) : files++; };
  walk(path.join(worldsDir, t));
}
console.log(`读法：${base || '顶层'}  →  ${worldsDir}`);
console.log(`找到 ${targets.length} 个示例世界、共 ${files} 个文件：`);
for (const t of targets) console.log('  · ' + t);

if (!apply) { console.log('\n（预览模式，没动任何文件；加 --apply 才移进回收站）'); process.exit(0); }

if (!fs.existsSync(TRASH)) fs.mkdirSync(TRASH, { recursive: true });
const idx = readIndex();
const ts = Date.now();
let n = 0;
const moved = [];
for (const t of targets) {
  const src = path.join(worldsDir, t);
  let name = `${ts}-${t}`;
  while (fs.existsSync(path.join(TRASH, name))) { n++; name = `${ts}-${n}-${t}`; }
  fs.renameSync(src, path.join(TRASH, name));
  idx.push({
    id: `${ts}-${n}-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'world',
    relPath: base ? path.join(base, t) : t,
    trashName: name,
    ts,
    title: t,
    world: t,
  });
  moved.push(t);
  n++;
}
fs.writeFileSync(INDEX, JSON.stringify(idx, null, 2), 'utf8');
console.log(`\n已移进回收站：${moved.length} 个世界（回收站 → 世界 可恢复）`);
