/** 灵框 · 派生索引守卫（2026-12-07）
 *
 *  索引是缓存，但缓存坏了会静默骗人（链接指错、反链少一半、增量永远不更新）。
 *  所以这里锁四件事：
 *    ① 语义：双链抽出、同世界解析、同名优先同时间线/同类型、断链单列、跨世界不连
 *    ② 语境：围栏代码块里的 `[[…]]` 不算链接；点开头目录 / `.lingkuang` 不进索引
 *    ③ 增量：文件没变就一条都不解析；改一个文件只重解析那一个
 *    ④ 查询：搜索按名字优先、图里没有自链
 *
 *  跑法：
 *    node tools/roundtrip/index.cjs            # 只看小样
 *    node tools/roundtrip/index.cjs <vault>    # 顺手扫一份真实库，打印真实数字（只读，不写盘）
 *
 *  退出码：全过 0，有失败 1。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const idxMod = require('../../index-build.js');

let failed = 0;
let passed = 0;

function ok(cond, what, extra) {
  if (cond) { passed++; return true; }
  failed++;
  console.log('  ✗ ' + what + (extra === undefined ? '' : '  →  ' + JSON.stringify(extra)));
  return false;
}
function eq(a, b, what) { return ok(a === b, what + `（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`); }

/* ── 小样 ─────────────────────────────────────────────────── */

function writeFile(root, rel, text) {
  const p = path.join(root, rel.split('/').join(path.sep));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
  return p;
}

function makeFixture(root) {
  writeFile(root, '世界一/_设定/角色/艾拉.md', [
    '---', 'id: e1', 'name: 艾拉', 'type: 角色', '---',
    '#正文：',
    '她来自 [[维斯莱特]]，但没去过 [[不存在的地方]]。',
    '同一句里再提一次 [[维斯莱特]] 不算两条。',
    '',
  ].join('\n'));
  writeFile(root, '世界一/_设定/地点/维斯莱特.md', ['---', 'id: e2', 'name: 维斯莱特', 'type: 地点', '---'].join('\n'));
  writeFile(root, '世界一/_设定/地点/同名.md', ['---', 'id: e3', 'name: 同名', 'type: 地点', '---'].join('\n'));
  writeFile(root, '世界一/_设定/角色/同名.md', ['---', 'id: e4', 'name: 同名', 'type: 角色', '---'].join('\n'));
  writeFile(root, '世界一/_设定/角色/指同名.md', ['---', 'id: e5', 'name: 指同名', 'type: 角色', '---', '#正文：', '她其实是 [[同名]]。'].join('\n'));
  writeFile(root, '世界一/主线/事件/开局.md', [
    '---', 'id: n1', 'title: 开局', 'year: -120-03-01', '---',
    '#正文：',
    '[[艾拉|她]] 站在山脚，也提到 [[同名]]。',
  ].join('\n'));
  writeFile(root, '世界一/主线/事件/围栏.md', [
    '---', 'id: n2', 'title: 围栏', 'year: 98-12-31 18', '---',
    '```',
    '[[这行不是链接]]',
    '```',
    '这一行也不是 [[]] 空的。',
  ].join('\n'));
  writeFile(root, '世界一/索引.md', '# 世界一\n- [[开局]]\n');   /* 世界根下的索引笔记：v1 不收（已知缺口） */
  writeFile(root, '世界一/_设定/角色/.藏起来.md', '---\nid: e9\nname: 藏\n---\n');
  writeFile(root, '世界一/.lingkuang/vault.json', '{"worldsBase":""}');
  /* 跨世界：世界二里提「艾拉」不该连到世界一的 e1（v1 只连同世界） */
  writeFile(root, '世界二/_设定/组织/无关.md', '---\nid: e6\nname: 无关\n---\n#正文：\n[[艾拉]]\n');
}

function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-index-'));
  try {
    makeFixture(root);

    console.log('· 第一次全量建');
    const idx = idxMod.buildIndex({ root, prev: null });
    eq(Object.keys(idx.entries).length, 8, '条目数（点开头目录 / .lingkuang / 世界根索引笔记都不进）');
    eq(idx.stats.parsed, 9, '读盘解析了 9 个 .md（8 个认得 + 1 个索引笔记）');
    eq(idx.stats.skipped, 1, '跳过的只有那份索引笔记');
    eq(idx.entries.e1.name, '艾拉', '实体名字');
    eq(idx.entries.n1.name, '开局', '节点名字取 title');
    eq(idx.entries.n1.year, -120, '年份取负数（公元前）');
    eq(idx.entries.e1.links.length, 2, '同一名字出现两次只算一条');
    eq(idx.entries.n1.links.length, 2, '[[艾拉|她]] 的别名不影响目标');

    console.log('· 解析');
    eq(idx.entries.e1.linkIds[0], 'e2', '同世界内按名字解析到 e2');
    eq(idx.entries.e5.linkIds[0], 'e4', '同名时优先同类型（e5 是角色 → 选角色那条）');
    eq(idx.entries.n1.linkIds[0], 'e1', '节点第一条链接');
    eq(idx.entries.n1.linkIds[1], 'e3', '同名时节点没有偏好 → 按 id 排序取第一个（与目录遍历顺序无关）');
    eq(idx.entries.n2.links.length, 0, '围栏代码块里的 [[…]] 不算链接');
    eq(idx.unresolved.length, 2, '断链两条（不存在的地方 + 跨世界的 艾拉）');
    eq(idx.unresolved.map((u) => u.name).sort().join(','), '不存在的地方,艾拉', '断链名字');
    eq(idx.entries.e6.linkIds.length, 0, '跨世界不连（世界二提艾拉解析不到）');

    console.log('· 反链');
    ok(idx.entries.e1.backlinks.includes('n1'), '艾拉 的反链里有 开局');
    ok(idx.entries.e2.backlinks.includes('e1'), '维斯莱特 的反链里有 艾拉');

    console.log('· 图');
    const g = idxMod.graphOf(idx, '世界一');
    eq(g.nodes.length, 7, '世界一的点');
    eq(g.edges.length, 4, '世界一的边');
    ok(g.edges.every((x) => x.from !== x.to), '图里没有自链');
    eq(idxMod.graphOf(idx, '世界二').edges.length, 0, '世界二的边');

    console.log('· 搜索');
    eq(idxMod.searchIndex(idx, '维斯莱特')[0].id, 'e2', '搜索里名字命中的排第一');
    eq(idxMod.searchIndex(idx, '山脚').length, 1, '正文命中');

    console.log('· 增量');
    const again = idxMod.buildIndex({ root, prev: idx });
    eq(again.stats.parsed, 0, '文件没变 → 一个都不重新解析');
    eq(Object.keys(again.entries).length, 8, '条目数不变');

    const p = path.join(root, '世界一/主线/事件/围栏.md');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('这一行也不是 [[]] 空的。', '补一句 [[艾拉]]。'), 'utf8');
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(p, t, t);
    const inc = idxMod.buildIndex({ root, prev: again });
    eq(inc.stats.parsed, 1, '改一个文件 → 只重解析那一个');
    eq(inc.entries.n2.linkIds[0], 'e1', '改后的链接生效');
    ok(inc.entries.e1.backlinks.includes('n2'), '反链跟着更新');

    console.log('· 删除');
    fs.unlinkSync(path.join(root, '世界一/_设定/地点/同名.md'));
    const del = idxMod.buildIndex({ root, prev: inc });
    eq(Object.keys(del.entries).length, 7, '删掉文件 → 条目跟着掉');
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* 临时目录，删不掉不挡 */ }
  }

  /* 可选：扫一份真实库，只打印数字（绝不写盘） */
  const real = process.argv[2];
  if (real && fs.existsSync(real)) {
    console.log('\n· 真实库：' + real);
    const t0 = Date.now();
    const idx = idxMod.buildIndex({ root: real, prev: null });
    const ms = Date.now() - t0;
    const s = idx.stats;
    console.log(`  条目 ${s.entries}（节点 ${s.nodes} / 实体 ${s.entities}）· 链接 ${s.links}（解析 ${s.resolved}）· 断链 ${s.unresolved} · 孤岛 ${s.orphans}`);
    console.log(`  跳过 ${s.skipped} 个文件 · 全量建耗时 ${ms}ms`);
    const names = idx.unresolved.slice(0, 5).map((u) => u.name);
    if (names.length) console.log('  断链样例：' + names.join('、'));
  }

  console.log(`\n${failed === 0 ? '✓ 全过' : '✗ 有失败'}：${passed} 项通过，${failed} 项失败`);
  process.exit(failed === 0 ? 0 : 1);
}

run();
