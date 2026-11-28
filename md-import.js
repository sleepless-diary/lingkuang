/** 灵框 · 散文件的「这堆文件该怎么读」（第一百五十六轮，2026-11-28）
 *
 *  第一百五十五轮做到了"层 0：切成块"。这一层解决下一个问题：
 *  **同一个人的几份原稿，标题级别含义不一样**（实测：`第一世界.txt` 是 `#` 大块 / `##` 细分；
 *  `人物集.txt` 是 `##` 世界 / `#` 人物 —— 反的）。所以不能硬编码" `#` 是世界"。
 *
 *  三步（全部可解释、可复算）：
 *    ① `classifyFile()`  每份文件是**世界正文 / 人物集 / 故事 / 灵感桶**之一（按内容特征，不按文件名）；
 *    ② `proposeImport()` 给 1~2 个**候选读法**，每个都带"这样读会得到什么"的预览（不让人回答术语）；
 *    ③ `applyProfile()`  按选中的读法生成**导入计划**（世界 / 设定条目 / 时间线行 / 故事），
 *       计划本身是数据，UI 只负责摆出来 + 让人勾掉不要的。
 *
 *  三条纪律：
 *    · **候选是"读法"不是"设置"**：选项名写结果（"3 个世界、12 条设定"），不写"H1/H2"；
 *    · **判不准就不判**：拿不到证据的文件归 `bucket`（灵感/待办），绝不硬塞进设定库；
 *    · **计划可改可重导**：原稿不删，profile 记住上一次（`<vault>/.lingkuang/import-profile.json`）。
 */

'use strict';

const split = require('./md-split.js');
const doc = require('./md-doc.js');

const WORLD_PREFIX = /^(世界观|世界|World)\s*[：:]\s*/i;

/** 每级标题各出现几次（只数 `#` 行的块） */
function levelCounts(blocks) {
  const counts = new Map();
  for (const b of blocks) {
    if (!b.headLine) continue;
    counts.set(b.level, (counts.get(b.level) ?? 0) + 1);
  }
  return counts;
}

/** 块里有没有"章节"标题（第N话/章/回/幕/集） */
const hasStory = (blocks) => blocks.some((b) => /第[一二三四五六七八九十百千\d]+[话章回幕集]/.test(b.title));

/**
 * 一份文件是干什么的。只看**内容特征**，不看文件名 —— 文件名只用来当世界名兜底。
 * 返回 { kind, worldName, reasons[] }，kind ∈ entries | sections | story | bucket
 *
 * 世界名怎么定（实测两种原稿写法不同，所以按**层级关系**判，不按级别数字判）：
 *   · 第一块比"正文用的那一级"更**深**（`##` 包着 `#`）且自己不带字段 ⇒ 它是容器名
 *     （`人物集.txt`：`## 维斯莱特` 包着 `# 夕颜`）；
 *   · 第一块带 `世界观：` 前缀 ⇒ 取冒号后面（`第一世界.txt`：`# 世界观：维斯莱特`）；
 *   · 其余一律用文件名（`第三世界.txt` 的第一块是 `# “衔尾蛇”计划`，那是一节、不是世界名）。
 */
function classifyFile(name, text) {
  const r = split.parseLoose(text);
  const blocks = r.blocks;
  const counts = levelCounts(blocks);
  const fieldBlocks = blocks.filter((b) => b.kind === 'fields').length;
  const tlBlocks = blocks.filter((b) => b.kind === 'timeline').length;
  const reasons = [];
  const fileBase = String(name || '').replace(/\.[^.]+$/, '');

  /* 正文用哪一级：出现次数最多的那个标题级别 */
  let entryLevel = 0;
  let best = 0;
  for (const [lv, n] of counts) if (n > best) { best = n; entryLevel = lv; }
  const first = blocks[0];
  const firstIsContainer = !!first && !!first.headLine && !first.fields.length
    && (first.level > entryLevel || WORLD_PREFIX.test(first.title));

  let worldName = '';
  if (firstIsContainer) {
    const m = WORLD_PREFIX.exec(first.title);
    worldName = (m ? first.title.slice(m[0].length) : first.title).trim();
    reasons.push(`第一块「${first.title.slice(0, 12)}」是容器（${'#'.repeat(first.level)}，正文用 ${'#'.repeat(entryLevel || 0)}）`);
  } else if (first && WORLD_PREFIX.test(first.title)) {
    const m = WORLD_PREFIX.exec(first.title);
    worldName = first.title.slice(m[0].length).trim();
  }

  /* 故事：有「第N话」这类块，且字段很少 */
  if (hasStory(blocks) && fieldBlocks <= 1) {
    reasons.push('有「第N话/章/回」这类块');
    return { kind: 'story', worldName: worldName || fileBase, reasons, split: r };
  }

  /* 条目集 / 分节正文：有 ≥3 个块，且至少有一个标题级别 */
  if (blocks.length >= 3 && counts.size > 0) {
    if (fieldBlocks) reasons.push(`${fieldBlocks} 个块各带字段`);
    if (tlBlocks) reasons.push(`${tlBlocks} 条时间线块`);
    return {
      kind: fieldBlocks >= 3 ? 'entries' : 'sections',
      worldName: worldName || fileBase,
      reasons,
      split: r,
    };
  }

  /* 段数多、又没有标题 ⇒ 灵感桶 / 待办清单（**不硬塞进设定库**）。
     ⚠️ 阈值 8 是有意的：**"一整段描述就是我的世界观"必须能进来**（1~7 段照旧当世界正文），
     只有"几十段互不相干的话"才归桶 —— 那种才真是灵感碎片。 */
  if (blocks.length >= 8) {
    reasons.push(`${blocks.length} 段互不相干的文字`);
    return { kind: 'bucket', worldName: worldName || fileBase, reasons, split: r };
  }
  reasons.push(blocks.length ? `${blocks.length} 段、没有标题` : '空文件');
  return { kind: 'sections', worldName: worldName || fileBase, reasons, split: r };
}

/** 一组文件的整体画像（给界面看的"事实"，不是结论） */
function describe(files) {
  return files.map((f) => {
    const c = classifyFile(f.name, f.text);
    const s = c.split.stats;
    return {
      name: f.name,
      kind: c.kind,
      reasons: c.reasons,
      worldName: c.worldName,
      blocks: s.blocks,
      fieldBlocks: s.blocksWithFields,
      timelines: s.timelines,
      stories: s.stories,
    };
  });
}

/** 世界 → 条目/时间线/故事 的归属：文件名兜底，同一世界里合并。
 *  `profile.bucketAsEntries` 打开时，灵感/待办那种桶也会被当成条目（默认不开）。 */
function buildPlan(files, profile) {
  const p = profile || {};
  const worlds = new Map();
  const ensure = (name) => {
    const key = name || '未命名世界';
    if (!worlds.has(key)) worlds.set(key, { name: key, entries: [], timeline: [], story: [] });
    return worlds.get(key);
  };

  for (const f of files) {
    const c = classifyFile(f.name, f.text);
    if (c.kind === 'bucket' && !p.bucketAsEntries) continue;   /* 不硬塞进设定库 */
    const w = ensure(c.worldName || f.name.replace(/\.[^.]+$/, ''));
    const container = c.split.blocks[0] && c.split.blocks[0].headLine
      && !c.split.blocks[0].fields.length
      && (c.split.blocks[0].level > 1 || WORLD_PREFIX.test(c.split.blocks[0].title))
      ? c.split.blocks[0] : null;

    for (const b of c.split.blocks) {
      if (!b.body && !b.fields.length) continue;
      if (b.kind === 'timeline') {
        for (const fld of b.fields) {
          const year = Number(String(fld.key).replace(/[^\d-]/g, ''));
          if (!Number.isNaN(year)) w.timeline.push({ year, title: fld.value, source: f.name });
        }
        continue;
      }
      if (c.kind === 'story') {
        if (b.body) w.story.push({ title: b.title, body: b.body, source: f.name });
        continue;
      }
      /* 容器的那个标题块本身不是条目（它就是世界名） */
      if (b === container) continue;
      w.entries.push({
        title: b.title,
        fields: b.fields,
        bodyLen: b.body.length,
        body: b.body,
        source: f.name,
        kind: b.kind,
      });
    }
  }

  const list = [...worlds.values()];
  return {
    worlds: list,
    counts: {
      worlds: list.length,
      entries: list.reduce((n, w) => n + w.entries.length, 0),
      timeline: list.reduce((n, w) => n + w.timeline.length, 0),
      story: list.reduce((n, w) => n + w.story.length, 0),
    },
  };
}

/**
 * 候选读法。现在只有一种"读法维度"（文件级分类 + 标题级别自动判定），
 * 所以正常情况下给 1 个候选；当**同一份文件既是条目集又像世界正文**时再给第 2 个。
 * 每个候选都带 `label`（写结果）与 `counts`（会得到什么）。
 */
function proposeImport(files) {
  const desc = describe(files);
  const plan = buildPlan(files, null);
  const c = plan.counts;
  const label = `${c.worlds} 个世界 · ${c.entries} 条设定 · ${c.timeline} 条时间线 · ${c.story} 段故事`;
  const out = [{ id: 'auto', label, profile: { version: 1, heading: 'auto' }, plan }];

  /* 第二个候选：把"桶"（灵感/待办）里的段落也当条目 —— 有人就是这么用的 */
  const buckets = desc.filter((d) => d.kind === 'bucket');
  if (buckets.length) {
    const plan2 = buildPlan(files, { bucketAsEntries: true });
    /* 桶的块没有标题级别，按"每条一段"进对应世界的设定库 */
    for (const f of files) {
      const cc = classifyFile(f.name, f.text);
      if (cc.kind !== 'bucket') continue;
      const wName = f.name.replace(/\.[^.]+$/, '');
      let w = plan2.worlds.find((x) => x.name === wName);
      if (!w) { w = { name: wName, entries: [], timeline: [], story: [] }; plan2.worlds.push(w); }
      for (const b of cc.split.blocks) {
        if (!b.body) continue;
        w.entries.push({ title: b.title, fields: b.fields, bodyLen: b.body.length, body: b.body, source: f.name, kind: 'prose' });
      }
    }
    const c2 = plan2.counts;
    out.push({
      id: 'buckets-as-entries',
      label: `也把灵感/待办当条目：${plan2.worlds.length} 个世界 · ${plan2.worlds.reduce((n, w) => n + w.entries.length, 0)} 条`,
      profile: { version: 1, heading: 'auto', bucketAsEntries: true },
      plan: plan2,
    });
  }
  return { description: desc, candidates: out };
}

/** 按存下来的 profile 复算（下次导入同一批文件不再问） */
function applyProfile(files, profile) {
  const p = profile || { version: 1, heading: 'auto' };
  const plan = buildPlan(files, p);
  if (p.bucketAsEntries) {
    for (const f of files) {
      const cc = classifyFile(f.name, f.text);
      if (cc.kind !== 'bucket') continue;
      const wName = p.worldOf ? (p.worldOf[f.name] || f.name.replace(/\.[^.]+$/, '')) : f.name.replace(/\.[^.]+$/, '');
      let w = plan.worlds.find((x) => x.name === wName);
      if (!w) { w = { name: wName, entries: [], timeline: [], story: [] }; plan.worlds.push(w); }
      for (const b of cc.split.blocks) {
        if (!b.body) continue;
        w.entries.push({ title: b.title, fields: b.fields, bodyLen: b.body.length, body: b.body, source: f.name, kind: 'prose' });
      }
    }
  }
  return plan;
}

/** 从正文里**摘掉**已经变成字段的那几行（`种族：普兽` / `- 种族：普兽`）。
 *  为什么要摘：字段已经进 frontmatter 了，正文里再留一份就是同一件事两个真相 ——
 *  用户改了字段，正文那行还是旧的。原件在 `_原始/` 里，一个字节都没少。 */
function stripFieldLines(body, fields) {
  if (!fields || !fields.length) return body;
  const want = new Set(fields.map((f) => `${f.key}\u0000${f.value}`));
  const keep = [];
  for (const line of String(body ?? '').split('\n')) {
    const f = split.fieldLine(line.trim().replace(/^[-*]\s+/, ''));
    if (f && want.has(`${f.key}\u0000${f.value}`)) continue;
    keep.push(line);
  }
  return keep.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 计划 → 要写的文件（纯函数，不碰磁盘）。落盘由主进程做，守卫也能直接测。
 *
 *  产物形状（全部按灵框自己的约定，所以扫一遍就能读回来）：
 *    · `<世界>/时间线.md`             索引格式（`80年：蚀兽出现`）
 *    · `<世界>/_设定/<类型>/<标题>.md`  实体文件（frontmatter 存字段 + `#正文：`）
 *    · `<世界>/故事/<作品>/<标题>.md`   故事段落
 *    · `<世界>/_原始/<原文件名>`        原件（`opts.originals` 给内容；不给就只列路径）
 *
 *  id 由 `世界|标题` 算（同 md-index 的做法）：**同一批文件重导不会生出第二份**。
 */
function materialize(plan, opts) {
  const o = opts || {};
  const out = [];
  const used = new Map();
  const idOf = (ws, title) => {
    let h = 5381;
    const s = `${ws}|${title}`;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    let id = 'imp-' + h.toString(36);
    const n = (used.get(id) ?? 0) + 1;
    used.set(id, n);
    if (n > 1) id += '-' + n;
    return id;
  };
  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名';

  for (const w of plan.worlds || []) {
    const ws = safe(w.name);

    /* ① 时间线：索引格式 */
    if (w.timeline && w.timeline.length) {
      const lines = ['---', 'tags:', '    - 时间线', '---', '# 时间线', ''];
      for (const t of w.timeline) lines.push(`${t.year}年：${t.title}`);
      lines.push('');
      out.push({ relPath: `${ws}/时间线.md`, content: lines.join('\n'), kind: 'timeline' });
    }

    /* ② 设定条目：落成实体文件（带 id，扫得回来） */
    for (const e of w.entries || []) {
      const type = safe(e.type || o.defaultType || '设定');
      /* 字段已经进 frontmatter 了，正文里就把那几行摘掉（同一件事别留两个真相）；
         原件在 `_原始/` 里，一个字节都没少。 */
      const body = stripFieldLines(e.body || '', e.fields || []);
      const ent = {
        id: idOf(ws, e.title),
        name: e.title,
        doc: body,
        ...(e.fields && e.fields.length
          ? { properties: Object.fromEntries(e.fields.map((f) => [f.key, f.value])) }
          : {}),
      };
      out.push({
        relPath: `${ws}/_设定/${type}/${safe(e.title)}.md`,
        content: doc.applyEntityMd('', ent, type),
        kind: 'entity',
        entity: ent,
      });
    }

    /* ③ 故事：一段一个文件。作品名默认取来源文件名；来源名与世界名相同就省掉这一层
       （否则会写出 `故事/故事/故事/第一话.md` 这种三层同名）。 */
    for (const s of w.story || []) {
      const work = safe(o.storyWork || String(s.source || '故事').replace(/\.[^.]+$/, ''));
      const dir = work === ws ? `${ws}/故事` : `${ws}/故事/${work}`;
      out.push({
        relPath: `${dir}/${safe(s.title)}.md`,
        content: `${s.body || ''}\n`,
        kind: 'story',
      });
    }
  }

  /* ④ 原件：一字不改地放进**世界父目录**下的 `_原始/`（`opts.originals` = [{name, text}]）。
     为什么不按世界分：原件是"原料"，世界是从原料里读出来的结论；分到各世界会把同一批原料
     散在多处，而且重导时会漂。`_原始/` 与 `_设定/`、`assets/` 一样是保留目录，扫描会跳过。 */
  for (const f of o.originals || []) {
    out.push({
      relPath: `_原始/${safe(f.name)}`,
      content: f.text,
      kind: 'original',
    });
  }

  return out;
}

module.exports = { classifyFile, describe, buildPlan, proposeImport, applyProfile, materialize };
