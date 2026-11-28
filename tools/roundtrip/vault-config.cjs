/** 灵框 · 库读法守卫（第一百五十二轮，2026-11-28）
 *
 *  守 `vault-config.js`：`<vault>/.lingkuang/vault.json` 里的 `worldsBase` 决定「世界 = 哪一层目录」。
 *  这份配置是**用户手可改的 JSON**，所以两条必须守住：
 *    ① 路径不许跑出 vault（`..` / 绝对路径 / 盘符 一律作废成默认读法）；
 *    ② 没配置 = 老行为（顶层目录 = 世界），不能因为"有配置文件"就把读法变了。
 *  另外守探测：它只**给建议**，不许把 `整理/`（索引笔记那棵平行树）之类猜成世界根。
 *
 *  跑法：`node tools/roundtrip/vault-config.cjs`
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cfg = require('../../vault-config.js');

const results = [];
function check(name, ok, extra) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '   ' + JSON.stringify(extra) : ''}`);
}

/* ── ① 路径安全 ── */
{
  check('① 正常相对路径原样', cfg.normalizeBase('设定') === '设定' && cfg.normalizeBase('a/b') === 'a/b', null);
  check('① 首尾斜杠被归一（必须是相对路径的写法）', cfg.normalizeBase('设定/子目录/') === '设定/子目录', cfg.normalizeBase('设定/子目录/'));
  check('① 开头带 `\\` 的也判废（Windows 上那是"当前盘根"，不是相对路径）', cfg.normalizeBase('\\设定\\子目录') === '', cfg.normalizeBase('\\设定\\子目录'));
  check('① `..` 作废', cfg.normalizeBase('../etc') === '' && cfg.normalizeBase('a/../../b') === '', null);
  check('① 绝对路径 / 盘符作废', cfg.normalizeBase('/etc/passwd') === '' && cfg.normalizeBase('C:\\Windows') === '', null);
  check('① 空值作废', cfg.normalizeBase('') === '' && cfg.normalizeBase(null) === '' && cfg.normalizeBase('   ') === '', null);
}

/* ── ② 目录解析 ── */
{
  const vault = path.join(os.tmpdir(), 'lk-cfg-fixture');
  check('② 没有配置 ⇒ 世界父目录 = vault 根', cfg.worldsDir(vault, { worldsBase: '' }) === vault, cfg.worldsDir(vault, { worldsBase: '' }));
  check('② 有配置 ⇒ 父目录 = vault/设定', cfg.worldsDir(vault, { worldsBase: '设定' }) === path.join(vault, '设定'), null);
  check('② 世界目录 = 父目录/<世界名>', cfg.worldDir(vault, '第一世界', { worldsBase: '设定' }) === path.join(vault, '设定', '第一世界'), null);
  check('② 世界名的非法字符被换掉', cfg.worldDir(vault, 'a/b', { worldsBase: '' }) === path.join(vault, 'a_b'), null);
  check('② 回收站相对路径带上前缀', cfg.worldRel('第一世界', { worldsBase: '设定' }) === path.join('设定', '第一世界'), cfg.worldRel('第一世界', { worldsBase: '设定' }));
}

/* ── ③ 探测：只给建议 ── */
{
  const vault = path.join(os.tmpdir(), 'lk-cfg-detect');
  fs.rmSync(vault, { recursive: true, force: true });
  const w = (rel, text) => { const p = path.join(vault, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); };
  /* 用户的库形状：设定/ 是正文两棵树之一；整理/ 是索引笔记的平行树；讨论/ 是散篇 */
  w('设定/第一世界/时间线.md', '# 时间线\n\n80年：蚀兽出现\n');
  w('设定/第一世界/历史/第二次蚀渊入侵.md', '# 第二次蚀渊入侵\n');
  w('设定/第二世界/时间线.md', '# 时间线\n\n2053年：开端\n');
  w('整理/第一世界/索引.md', '# 索引\n');
  w('讨论/讨论方向.md', '# 讨论\n');

  const cands = cfg.detectCandidates(vault);
  check('③ 探测到「设定」这一层（两个子世界、都带时间线.md）',
    cands.length === 1 && cands[0].base === '设定' && cands[0].children === 2 && cands[0].withIndex === 2, cands);
  check('③ 只有 1 个子目录的 `整理/` 不算候选', !cands.some((c) => c.base === '整理'), null);
  check('③ 自己这层全是散篇的 `讨论/` 不算候选', !cands.some((c) => c.base === '讨论'), null);

  /* 读/写配置 */
  const p = cfg.writeConfig(vault, { worldsBase: '设定' });
  check('③ 写进 `<vault>/.lingkuang/vault.json`', p === path.join(vault, '.lingkuang', 'vault.json') && fs.existsSync(p), p);
  check('③ 读回来一致', cfg.readConfig(vault).worldsBase === '设定', cfg.readConfig(vault));
  fs.writeFileSync(p, '{ 这不是合法 JSON', 'utf8');
  check('③ 配置坏掉 ⇒ 回默认读法（不炸）', cfg.readConfig(vault).worldsBase === '', null);
  fs.writeFileSync(p, JSON.stringify({ worldsBase: '../../外面' }), 'utf8');
  check('③ 配置里写了 `..` ⇒ 回默认读法', cfg.readConfig(vault).worldsBase === '', null);

  fs.rmSync(vault, { recursive: true, force: true });
}

const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exitCode = pass === results.length ? 0 : 1;
