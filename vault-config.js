/** 灵框 · 库的读法（`<vault>/.lingkuang/vault.json`）
 *
 *  为什么需要它（第一百五十二轮）：别人的 Obsidian 库通常是**两层**的 ——
 *  `设定/第一世界/{时间线.md, 历史/*.md, 地理/*.md}`。灵框默认「顶层目录 = 一个世界」，
 *  于是 `设定` 成了世界、`第一世界` 成了它下面的一条时间线，而真正的时间线 `时间线.md`、分类目录
 *  `历史/` 全错位。这里给库一个显式读法：
 *
 *    { "worldsBase": "设定" }      ⇒ 世界 = `设定/` 下的那些目录
 *    { "worldsBase": "" }（缺省）  ⇒ 世界 = vault 顶层目录（老行为）
 *
 *  三条纪律：
 *    ① **不改用户的笔记**：这个文件住在 `.lingkuang/`（点开头，Obsidian 不当笔记），里面只有读法。
 *    ② **手改算数**：用户可以自己写/删；删掉就回到默认读法。
 *    ③ **路径必须被关在 vault 里**：`worldsBase` 来自用户手改的 JSON，`..` 与绝对路径一律作废。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DIR = '.lingkuang';
const FILE = 'vault.json';

/** vault 里哪些顶层名字不算世界（与 main.js 的 isReservedDir 对齐；这里只求稳，不求全） */
const RESERVED = new Set(['assets', '.trash', '.obsidian', '.git', 'node_modules']);

function configPath(vaultDir) {
  return path.join(vaultDir, DIR, FILE);
}

/** `<世界名>` → 目录名（与 main.js 的 safeName 同一套规则） */
function safeName(name) {
  return String(name || '').replace(/[\\/:*?"<>|]/g, '_');
}

/** 把 `worldsBase` 归一成 `a/b` 这种相对路径；不合法（绝对路径 / 盘符 / `..`）一律作废成 ''。 */
function normalizeBase(base) {
  const raw = String(base || '').replace(/\\/g, '/').trim();
  if (!raw) return '';
  /* 绝对路径与盘符**直接判废**，而不是悄悄去掉前缀 —— 悄悄去前缀会把 `/etc` 变成 `etc`、
     `\设定` 变成 `设定`，读起来像"配置生效了"，实际指的是另一个目录。 */
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return '';
  const parts = raw.replace(/\/+$/, '').split('/').filter((p) => p !== '');
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) return '';
  return parts.join('/');
}

/** 读配置。文件不存在 / 坏掉 / 不合法 ⇒ 默认读法（顶层 = 世界）。 */
function readConfig(vaultDir) {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(vaultDir), 'utf8'));
    return { worldsBase: normalizeBase(j && j.worldsBase) };
  } catch (err) {
    return { worldsBase: '' };
  }
}

/** 写配置（`worldsBase: ''` 会写成一个空串 —— 与"没有文件"等价，但让用户看得见这个开关）。 */
function writeConfig(vaultDir, cfg) {
  const p = configPath(vaultDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const body = { worldsBase: normalizeBase(cfg && cfg.worldsBase) };
  fs.writeFileSync(p, JSON.stringify(body, null, 2) + '\n', 'utf8');
  return p;
}

/** 世界的**父目录**：`<vault>/<worldsBase>`。 */
function worldsDir(vaultDir, cfg) {
  const base = normalizeBase((cfg || readConfig(vaultDir)).worldsBase);
  return base ? path.join(vaultDir, ...base.split('/')) : vaultDir;
}

/** 某个世界的目录：`<vault>/<worldsBase>/<世界名>`。 */
function worldDir(vaultDir, name, cfg) {
  return path.join(worldsDir(vaultDir, cfg), safeName(name));
}

/** 世界目录在 vault 里的**相对路径**（回收站索引要它）。 */
function worldRel(name, cfg) {
  const base = normalizeBase((cfg || {}).worldsBase);
  return base ? path.join(base, safeName(name)) : safeName(name);
}

/** 一个目录里有没有 `.md`（深度 1，跳过隐藏子目录）。 */
function hasNotes(dir) {
  let ok = false;
  try {
    const ents = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of ents) {
      if (e.isFile() && /\.md$/i.test(e.name)) return true;
      if (e.isDirectory() && e.name.startsWith('.')) continue;
      if (e.isDirectory() && hasNotes(path.join(dir, e.name))) return true;
    }
  } catch (err) { /* 读不了当没有 */ }
  return ok;
}

/** 这个目录像不像「一个世界」：里面有笔记（自己这层或下一层），或者有索引文件。 */
function looksLikeWorld(dir) {
  if (['时间线.md', 'timeline.md'].some((n) => fs.existsSync(path.join(dir, n)))) return true;
  return hasNotes(dir);
}

/**
 * 探测「哪几层像世界目录」—— **只给建议，不替用户决定**。
 *
 *  判据：某个顶层目录 D
 *    · 自己这层**没有** `.md`（有笔记的多半就是世界本身，不是装世界的抽屉）；
 *    · 下面至少 2 个子目录各自像世界；
 *  返回按「子目录里带索引文件的个数」降序：
 *    `{ base, children, withIndex }` —— base 是相对 vault 的路径（可直接写进配置）。
 *
 *  ⚠️ 为什么只给建议：用户的库常常有平行的两棵树（`设定/` 是正文、`整理/` 是索引笔记），
 *  两棵都符合上面的判据，只有作者知道该把哪棵当世界。猜错 = 整个世界读成另一套东西。
 */
function detectCandidates(vaultDir) {
  const out = [];
  let tops = [];
  try { tops = fs.readdirSync(vaultDir, { withFileTypes: true }); } catch (err) { return out; }
  for (const t of tops) {
    if (!t.isDirectory() || t.name.startsWith('.') || RESERVED.has(t.name)) continue;
    const dir = path.join(vaultDir, t.name);
    let loose = false;
    let kids = [];
    try {
      const ents = fs.readdirSync(dir, { withFileTypes: true });
      loose = ents.some((e) => e.isFile() && /\.md$/i.test(e.name));
      kids = ents.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
    } catch (err) { continue; }
    if (loose || kids.length < 2) continue;
    const worldKids = kids.filter((k) => looksLikeWorld(path.join(dir, k.name)));
    if (worldKids.length < 2) continue;
    const withIndex = worldKids.filter((k) => fs.existsSync(path.join(dir, k.name, '时间线.md'))).length;
    out.push({ base: t.name, children: worldKids.length, withIndex });
  }
  out.sort((a, b) => (b.withIndex - a.withIndex) || (b.children - a.children));
  return out;
}

/** 导入读法（`.lingkuang/import-profile.json`）。
 *  与 `vault.json` 分开存：一个是"库怎么读"，一个是"这批文件怎么读"，混在一起改坏一个会连带另一个。 */
const PROFILE_FILE = 'import-profile.json';

function readImportProfile(vaultDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(vaultDir, DIR, PROFILE_FILE), 'utf8'));
    return j && typeof j === 'object' ? j : { version: 1 };
  } catch (err) {
    return { version: 1 };
  }
}

function writeImportProfile(vaultDir, profile) {
  const p = path.join(vaultDir, DIR, PROFILE_FILE);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(profile || { version: 1 }, null, 2) + '\n', 'utf8');
  return p;
}

module.exports = {
  DIR, FILE, configPath, safeName, normalizeBase,
  readConfig, writeConfig, worldsDir, worldDir, worldRel,
  readImportProfile, writeImportProfile,
  looksLikeWorld, hasNotes, detectCandidates,
};
