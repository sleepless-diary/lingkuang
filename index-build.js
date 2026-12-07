/** 灵框 · 派生索引（vault → 一份可重建的 JSON 索引）
 *
 *  一句话：**真相在文件里，这里只是缓存**。
 *    · 建索引只读文件，一个字节都不写回；删掉索引 / 改坏索引，下次启动重建，不丢任何用户数据。
 *    · 所以它不进 vault、不进备份、不参加任何"谁是真相"的争论。
 *
 *  为什么要有它（2026-12-07 用户拍的方向）：
 *    手机端要读设定、要画关系图，不能让手机去遍历目录 + 解析 markdown；
 *    桌面这边也需要「双链 / 反链 / 全文搜索」的现成索引，不然每次都得重扫。
 *    第 1 步只做索引层，数据放哪、谁覆盖谁一概不动。
 *
 *  与 md-doc.js 同口径：**解析只用那一份实现**（parseFm/parseValue），这里不另写一套 frontmatter 解析。
 *
 *  形状（v1）：
 *    {
 *      v: 1, builtAt,
 *      files:  { "<世界>/<…>/<文件>.md": [mtimeMs, size, id] },      // 增量依据
 *      entries:{ "<id>": Entry },
 *      byName: { "<世界>": { "<名字>": ["<id>", …] } },              // 同名多条按数组收
 *      unresolved: [{ world, from, name }],                          // 断链
 *      stats:  { entries, nodes, entities, links, resolved, unresolved, orphans, parsed, skipped }
 *    }
 *
 *  Entry：
 *    { id, kind:'node'|'entity', world, timeline?, type?, name, year?, path,
 *      links: [<名字>], linkIds: [<id>], backlinks: [<id>], text }
 */

'use strict';

const fs = require('fs');
const path = require('path');
const mdDoc = require('./md-doc.js');

const INDEX_VERSION = 1;
const MAX_TEXT = 20000;
/** 这些目录不是内容：点开头的（.trash / .lingkuang / .obsidian）+ 资源目录 */
const SKIP_DIRS = new Set(['assets', 'node_modules']);
const LINK_RE = /\[\[([^[\]\n]+?)\]\]/g;

function isSkipDir(name) { return name.startsWith('.') || SKIP_DIRS.has(name); }

/** 围栏代码块里的 `[[…]]` 不是链接（与 main.js 的 mdToNode 同一套判断：``` / ~~~ 翻转） */
function outsideFences(text) {
  const lines = String(text || '').split('\n');
  let fenced = false;
  const out = [];
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; out.push(''); continue; }
    out.push(fenced ? '' : line);
  }
  return out.join('\n');
}

/** 抽 `[[名字]]` / `[[名字|显示文字]]` / `[[名字#小节]]`，去重保序 */
function collectLinks(text) {
  const body = outsideFences(text);
  const out = [];
  const seen = new Set();
  LINK_RE.lastIndex = 0;
  let m;
  while ((m = LINK_RE.exec(body))) {
    let t = m[1];
    const bar = t.indexOf('|');
    if (bar !== -1) t = t.slice(0, bar);
    const hash = t.indexOf('#');
    if (hash !== -1) t = t.slice(0, hash);
    t = t.trim();
    if (!t) continue;
    if (!seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

/** 递归列出 vault 里所有 .md（相对路径，正斜杠） */
function listMd(root) {
  const out = [];
  const rec = (dir, rel) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (!isSkipDir(e.name)) rec(path.join(dir, e.name), r); continue; }
      if (e.name.endsWith('.md') && !e.name.startsWith('.')) out.push(r);
    }
  };
  rec(root, '');
  return out;
}

/** 路径 → 它在世界观里的位置。
 *  `<世界>/_设定/<类型>/<条目>.md`  = 实体
 *  `<世界>/<时间线>/<…>/<节点>.md`  = 节点（更深的分层不影响时间线归属）
 *  `<世界>/<文件>.md`（索引笔记）   = null，v1 不收（见 index-build 的已知缺口） */
function classify(rel) {
  const parts = rel.split('/');
  if (parts.length < 3) return null;
  const world = parts[0];
  if (parts[1] === '_设定') {
    if (parts.length < 4) return null;
    return { kind: 'entity', world, type: parts[2] };
  }
  return { kind: 'node', world, timeline: parts[1] };
}

/** frontmatter 值 → 人话（md-doc 的 parseValue 会去掉 JSON 引号、拆数组） */
function val(fm, key) {
  if (!fm || fm[key] === undefined) return undefined;
  return mdDoc.parseValue(fm[key]);
}

/** 年份只取 `year: 98-12-31 18` 的头一个整数（负数 = 公元前） */
function yearOf(v) {
  const m = /^(-?\d+)/.exec(String(v == null ? '' : v).trim());
  return m ? Number(m[1]) : undefined;
}

/** 解析一个 .md → Entry（认不出 id 的返回 null，交给调用方记 skipped） */
function parseEntry(rel, raw) {
  const c = classify(rel);
  if (!c) return null;
  let fm;
  try { fm = mdDoc.parseFm(raw).fm; } catch (e) { return null; }
  if (!fm) return null;
  const id = fm.id === undefined ? '' : String(val(fm, 'id') ?? '').trim();
  if (!id) return null;
  const base = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.md$/, '');
  const e = {
    id,
    kind: c.kind,
    world: c.world,
    path: rel,
    name: '',
    links: [],
    linkIds: [],
    backlinks: [],
    text: '',
  };
  if (c.kind === 'node') {
    if (c.timeline) e.timeline = c.timeline;
    e.name = String(val(fm, 'title') ?? '') || base;
    const y = yearOf(val(fm, 'year'));
    if (y !== undefined) e.year = y;
  } else {
    if (c.type) e.type = c.type;
    e.name = String(val(fm, 'name') ?? '') || base;
  }
  e.links = collectLinks(raw);
  /* 全文：去掉 frontmatter，其余原样（搜索用，不是正文展示） */
  const rest = String(mdDoc.parseFm(raw).rest ?? '');
  e.text = rest.slice(0, MAX_TEXT);
  return e;
}

/** 已建好的条目里，名字 → id 的候选表（按世界分）。
 *  同名多条时的优先级：同时间线/同类型 > 第一个 —— 由 `pickTarget()` 决定。 */
function buildByName(entries) {
  const byWorld = {};
  for (const e of Object.values(entries)) {
    const w = (byWorld[e.world] || (byWorld[e.world] = {}));
    (w[e.name] || (w[e.name] = [])).push(e.id);
  }
  return byWorld;
}

/** 断链 / 同名 → 落定一个目标：同世界内，优先同时间线（节点）或同类型（实体），否则第一个 */
function pickTarget(from, ids, entries) {
  if (!ids || !ids.length) return null;
  if (ids.length === 1) return ids[0];
  /* 先排序再挑：目录遍历顺序（readdir）在不同机器/文件系统上不保证一致，
     同名优先规则必须**只由数据决定**，否则同一份库在两台机器上会连出不同的边。 */
  const sorted = ids.slice().sort();
  for (const id of sorted) {
    const t = entries[id];
    if (!t) continue;
    if (from.kind === 'node' && from.timeline && t.timeline === from.timeline) return id;
    if (from.kind === 'entity' && from.type && t.type === from.type) return id;
  }
  return sorted[0];
}

/** 建索引。
 *  opts = { root, prev, force }
 *    root  = 世界父目录（`WORLDS_DIR()`）
 *    prev  = 上一次的索引（做增量用；不传 = 全量重建）
 *    force = true 时无视 mtime 全量重解析
 *  返回新索引；**不落盘**（落盘由主进程决定）。 */
function buildIndex(opts) {
  const root = opts.root;
  const prev = opts.prev && opts.prev.v === INDEX_VERSION ? opts.prev : null;
  const force = !!opts.force;
  const prevFiles = (prev && prev.files) || {};
  const prevEntries = (prev && prev.entries) || {};

  const files = {};
  const entries = {};
  const stats = { entries: 0, nodes: 0, entities: 0, links: 0, resolved: 0, unresolved: 0, orphans: 0, parsed: 0, skipped: 0 };

  for (const rel of listMd(root)) {
    const abs = path.join(root, rel.split('/').join(path.sep));
    let st;
    try { st = fs.statSync(abs); } catch (e) { continue; }
    const cached = prevFiles[rel];
    /* 认得 / 不认得的文件都要缓存 mtime：不认得的（索引笔记、别人的笔记）如果每次重解析，
       增量就假了 —— 一个库里有几份这种文件，每次查询都要重读一遍。 */
    const same = !force && cached && cached[0] === st.mtimeMs && cached[1] === st.size
      && (!cached[2] || prevEntries[cached[2]]);
    if (same) {
      files[rel] = cached;
      if (cached[2]) entries[cached[2]] = prevEntries[cached[2]];
      continue;
    }
    let raw;
    try { raw = fs.readFileSync(abs, 'utf8'); } catch (e) { stats.skipped++; continue; }
    stats.parsed++;
    let e;
    try { e = parseEntry(rel, raw); } catch (err) { e = null; }
    if (!e) { files[rel] = [st.mtimeMs, st.size, null]; stats.skipped++; continue; }
    if (entries[e.id]) { stats.skipped++; continue; }   /* 同 id 的另一份文件：先到先得 */
    files[rel] = [st.mtimeMs, st.size, e.id];
    entries[e.id] = e;
  }

  /* 解析链接（必须在全部条目到齐之后——链接可以指向文件遍历顺序里靠后的那条） */
  const byName = buildByName(entries);
  const unresolved = [];
  for (const e of Object.values(entries)) {
    const worldNames = byName[e.world] || {};
    for (const name of e.links) {
      const target = pickTarget(e, worldNames[name], entries);
      if (target) { e.linkIds.push(target); stats.resolved++; }
      else unresolved.push({ world: e.world, from: e.id, name });
    }
    stats.links += e.links.length;
  }
  /* 反链 = 正向边反过来；先按 id 建反向表，再摊到各条目上（自链不重复算） */
  const back = {};
  for (const e of Object.values(entries)) {
    for (const id of e.linkIds) {
      if (id === e.id) continue;
      (back[id] || (back[id] = [])).push(e.id);
    }
  }
  for (const e of Object.values(entries)) e.backlinks = back[e.id] || [];

  stats.entries = Object.keys(entries).length;
  for (const e of Object.values(entries)) {
    if (e.kind === 'node') stats.nodes++; else stats.entities++;
    if (!e.links.length && !e.backlinks.length) stats.orphans++;
  }
  stats.unresolved = unresolved.length;

  return {
    v: INDEX_VERSION,
    builtAt: Date.now(),
    files,
    entries,
    byName,
    unresolved,
    stats,
  };
}

/* ── 查询（都是纯函数，主进程和守卫共用） ── */

/** 全文/名字搜索。名字命中权重高，正文命中按出现次数最多计 3 次。 */
function searchIndex(idx, q, limit) {
  const query = String(q || '').trim().toLowerCase();
  const max = limit && limit > 0 ? limit : 50;
  if (!query || !idx) return [];
  const out = [];
  for (const e of Object.values(idx.entries || {})) {
    let score = 0;
    if (String(e.name).toLowerCase().includes(query)) score += 100;
    const text = String(e.text || '').toLowerCase();
    let hit = text.indexOf(query);
    let n = 0;
    while (hit !== -1 && n < 3) { n++; hit = text.indexOf(query, hit + 1); }
    score += n * 10;
    if (score > 0) out.push({ id: e.id, name: e.name, kind: e.kind, world: e.world, path: e.path, score });
  }
  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
  return out.slice(0, max);
}

/** 一张世界的图：点 = 条目，边 = 双链（自链丢掉，重边合并） */
function graphOf(idx, world) {
  if (!idx) return { nodes: [], edges: [] };
  const pick = (e) => !world || e.world === world;
  const nodes = Object.values(idx.entries || {}).filter(pick)
    .map((e) => ({ id: e.id, name: e.name, kind: e.kind, world: e.world, type: e.type, timeline: e.timeline, year: e.year, degree: e.linkIds.length + e.backlinks.length }));
  const ids = new Set(nodes.map((n) => n.id));
  const seen = new Set();
  const edges = [];
  for (const e of Object.values(idx.entries || {})) {
    if (!pick(e)) continue;
    for (const to of e.linkIds) {
      if (to === e.id || !ids.has(to)) continue;
      const key = e.id + '>' + to;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: e.id, to });
    }
  }
  return { nodes, edges };
}

module.exports = {
  INDEX_VERSION,
  buildIndex,
  parseEntry,
  collectLinks,
  classify,
  listMd,
  searchIndex,
  graphOf,
};
