/* 灵框 v3 · Electron 主进程
 * 职责：创建窗口 + 提供 user-data 文件读写（IPC）。
 * 渲染进程通过 preload 暴露的 window.lingkuangAPI 调用，数据落盘到
 * user-data/worldbuilding.json —— 世界观数据真正物理存储。
 */
const { app, BrowserWindow, ipcMain, Menu, dialog, shell } = require('electron');
/* 沙箱里跑 AI 写的纯函数脚本（第三百一十八轮，见 docs/SIMULATION-2026-12-08.md） */
let WorkerCtor = null;
try { WorkerCtor = require('worker_threads').Worker; } catch (e) { WorkerCtor = null; }
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
/* 文档契约（frontmatter 可编辑 / 正文不透明）。**主进程与守卫共用这一份实现**
   （`md-doc.js`，第一百四十八轮从 tools/roundtrip 提上来）：写盘不再是整文件重新序列化，
   而是对着磁盘上那份文件改，没变就不写。 */
const mdDoc = require('./md-doc.js');
const { parseFm, fmtProp, fmtKey, parseKey, yearToDateStr, applyNodeMd, applyEntityMd, applyImportedEntity, replaceWholeBody } = mdDoc;
const parseProp = mdDoc.parseValue;   /* 老名字，读侧一直这么叫 */
/* 索引笔记（第一百四十九轮）：`时间线.md` 一行一条 ⇒ 节点。同一个实现守卫也在用。 */
const mdIndex = require('./md-index.js');
/* 导入散文件（第一百五十五~一百五十七轮）：切块 / 分类 / 计划 / 落盘全是纯函数 */
const mdImport = require('./md-import.js');
/* 库的读法（第一百五十二轮）：`<vault>/.lingkuang/vault.json` 里的 `worldsBase`
   —— 别人的库常是 `设定/第一世界/…` 两层，顶层目录不是世界。 */
const vaultCfg = require('./vault-config.js');
/* 派生索引（2026-12-07）：vault → 双链/反链/全文/关系图。纯函数，守卫吃同一份。 */
const indexBuild = require('./index-build.js');

/** 世界的**父目录**（默认就是 vault 根） */
function WORLDS_DIR() { return vaultCfg.worldsDir(VAULT_DIR()); }
/** 某个世界的目录：`<vault>/<worldsBase>/<世界名>` */
function WORLD_ROOT(wsName) { return vaultCfg.worldDir(VAULT_DIR(), wsName); }
/** 世界目录在 vault 里的相对路径（回收站索引 / 移动文件要用） */
function REL_WORLD(wsName) { return vaultCfg.worldRel(wsName, vaultCfg.readConfig(VAULT_DIR())); }

/* proper app identity → userData goes to %APPDATA%\lingkuang, not Electron。
   setName 在 Electron 偶发时序 bug（Cannot read properties of undefined (reading 'setName')），
   用显式 setPath 兜底保证 userData 路径正确。 */
try { app.setName('lingkuang'); } catch (e) { /* 偶发时序 bug，setPath 保证路径 */ }
try { app.setPath('userData', path.join(app.getPath('appData'), 'lingkuang')); } catch (e) {}

/* 测试后门（与下面 LINGKUANG_TEST_DATA 同一族）：LINGKUANG_TEST_USERDATA=<目录> 把 userData
   （localStorage / settings.json / 词库副本）也一并隔离。**为什么必须有**：用户常常正开着正式应用，
   而两个实例共用一份 Chromium profile（Local Storage 是 LevelDB）会互相踩；更糟的是下面的单实例锁
   会让测试实例抢不到锁自杀，还顺手触发正式实例的 `second-instance` —— 把用户正在用的窗口关掉重开。 */
try {
  if (process.env.LINGKUANG_TEST_USERDATA) app.setPath('userData', process.env.LINGKUANG_TEST_USERDATA);
} catch (e) { /* 拿不到就退回正式目录，测试脚本会因脏起点而失败（可见，不会静默） */ }

/* ⭐ 测试实例**关掉 Chromium 的定时器节流**（2026-10-11 实测量到的真凶）：
   测试窗口是 `showInactive`（还可能落在屏幕外的 1920,0），文档 `visibilityState` 就是 `hidden` ⇒
   渲染进程被当成"后台页"节流：`setInterval(70ms)` 实际 **800ms 一次**、`setTimeout(150ms)` 实际
   **1000ms 一次**（`%TEMP%\lk75-throttle.cjs` 现场量出来的）。
   后果是所有"流式 / 分片 / 轮询落盘"的 e2e 全变成赌博：mock 每片隔 150ms、套件等 1~2.6s，
   节流一开就是每片 1s ⇒ 这一轮还没跑完就断言，红得毫无道理（历轮 `agent-stream` / `agent-dsml` /
   `agent-batch` 的"本机抖动"都是它）。只在测试 env 存在时加，正式运行一个字都不变。 */
if (process.env.LINGKUANG_TEST_USERDATA) {
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}

/* remove the application menu entirely — Alt must NOT summon a menu bar */
Menu.setApplicationMenu(null);

/* 数据文件路径。测试后门：LINGKUANG_TEST_DATA 环境变量指向测试数据文件时，
   读写都走它（不碰 %APPDATA% 真实数据）——用于测试新功能/调试损坏数据。 */
const DATA_FILE = () => process.env.LINGKUANG_TEST_DATA
  ? process.env.LINGKUANG_TEST_DATA
  : path.join(app.getPath('userData'), 'worldbuilding.json');
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');
/* 格式/结构体定义文件：kind → 应填字段集合（权威参考，autoFix 对照它补缺失字段）。
   测试后门：设了 LINGKUANG_TEST_DATA 就把它放在**同一个临时目录**里 —— 否则跑自动化测试时
   「结构体管理」面板会写进真实的 %APPDATA%\lingkuang\formats.json，改掉用户自己的模板。 */
const FORMATS_FILE = () => process.env.LINGKUANG_TEST_DATA
  ? path.join(path.dirname(process.env.LINGKUANG_TEST_DATA), 'formats.json')
  : path.join(app.getPath('userData'), 'formats.json');
/* vault 根目录（节点 .md 文件存储，Obsidian 可打开编辑）。测试后门 LINGKUANG_VAULT。 */
const VAULT_DIR = () => process.env.LINGKUANG_VAULT
  ? process.env.LINGKUANG_VAULT
  : path.join('F:/', 'lingkuang-vault');
/* 主窗口引用（vault 文件变化推送用） */
let mainWin = null;

/* ── vault 序列化：TimelineNode <-> .md（YAML frontmatter + #字段：值 正文，无 yaml 依赖）── */
/* 小数年份 ↔ YYYY[-MM[-DD[ HH[:MM[:SS]]]]]（存储层互转）：第一百四十八轮搬到 `md-doc.js`
   （`yearToDateStr`），因为**写盘**现在由那边的合并器负责，序列化规则必须只有一份。 */
/* 解析 frontmatter year 字符串（"312" / "312-07" / "312-07-15" / "312-07-15 13:30:05"）→ 已拆出的部件，缺省的不出现 */
function dateStrToYear(str) {
  const s = String(str).trim();
  const m = /^(-?\d+)(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:[ T](\d{1,2})(?::(\d{1,2}))?(?::(\d{1,2}))?)?$/.exec(s);
  if (!m) return { year: parseFloat(s) || 0 };   /* "312.5" 之类的小数年份：整串交给 parseFloat */
  const out = { year: +m[1] };
  if (m[2] !== undefined) out.month = +m[2];
  if (m[3] !== undefined) out.day = +m[3];
  if (m[4] !== undefined) {
    out.hour = +m[4];
    if (m[5] !== undefined) { out.minute = +m[5]; if (m[6] !== undefined) out.second = +m[6]; }
  }
  return out;
}

/* frontmatter 的读写规则（fmtProp / parseProp / fmtKey / parseKey / parseFm）第一百四十八轮搬到
   `md-doc.js`：写盘由那边的合并器负责，序列化规则必须只有一份。这里改由顶部 require 引入。
   节点 / 实体的「对象 → 文本」也搬过去了（`applyNodeMd` / `applyEntityMd`），这里只留**读**的解析。 */
function mdToNode(text) {
  const { fm, rest: rest0 } = parseFm(text);
  let rest = rest0;
  const node = {};
  ['id', 'title', 'precision', 'type'].forEach((k) => { if (fm[k] !== undefined) node[k] = fm[k]; });
  if (fm.year !== undefined) {
    const dt = dateStrToYear(fm.year);
    node.year = dt.year;
    /* month/day/hour/minute/second 都藏在 year 字符串里（year: 312-07-15 13:30:05），缺省的部件不补 */
    ['month', 'day', 'hour', 'minute', 'second'].forEach((k) => { if (dt[k] !== undefined) node[k] = dt[k]; });
  }
  /* 因果线：causes 存目标节点 id 数组（Obsidian 行内数组格式 [id1, id2]） */
  if (fm.causes !== undefined) { const c = parseProp(fm.causes); node.causes = Array.isArray(c) ? c.map(String) : []; }
  /* COW 副本的来源（只出现在"从父线继承后改过"的节点上） */
  if (fm.origin !== undefined && fm.origin !== '') node.origin = String(parseProp(fm.origin));
  /* 自定义笔记属性：frontmatter 里非固定 key 的任意键值 → properties（Obsidian 加的能读回） */
  const FIXED = ['id', 'title', 'year', 'precision', 'type', 'kind', 'causes', 'origin'];
  const props = {};
  Object.entries(fm).forEach(([k, v]) => { if (FIXED.includes(k) || mdDoc.PRESERVE_KEYS.has(k)) return; if (v !== undefined && v !== null) props[k] = parseProp(v); });
  if (Object.keys(props).length) node.properties = props;
  /* 解析：#字段：值 行（描述/正文 为结构标记）；空行后的自由正文收集为 doc。
     三条护栏，都是为了避免「本应用自己写出的文件再读回来就损坏」：
     1) ``` / ~~~ 围栏内的 #xxx： 一律当内容，不当标记；
     2) 已出现过的结构标记（描述/正文）再出现时算内容 —— 否则正文里写一行
        `#描述：xx` 会被当成真的描述标记，把正文顶进描述、正文被截断；
     3) 描述/正文 值内的空行是内容（markdown 段落靠空行分隔），不当字段终止符。
     未知 `#字段：` 行沿用旧行为（空行终止），保持手写 .md 的既有解释不变。 */
  const allLines = rest.split('\n');
  let desc = '', docParts = [];
  let cur = null, buf = [];
  let hadBodyTag = false;
  let inFence = false;
  const KNOWN_TAGS = ['描述', '正文'];
  const seenTags = new Set();
  const flush = () => { if (cur) { const v = buf.join('\n').trim(); if (cur === '描述') desc = v; else if (cur === '正文') docParts.push(v); else docParts.push(`#${cur}：\n${v}`); } };
  allLines.forEach((line) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = inFence ? null : line.match(/^#([^：:]+)[：:]\s*(.*)$/);
    const tag = m ? m[1].trim() : '';
    const isRepeatMarker = !!tag && KNOWN_TAGS.includes(tag) && seenTags.has(tag);
    if (m && !isRepeatMarker) {
      if (tag === '正文') hadBodyTag = true;
      if (KNOWN_TAGS.includes(tag)) seenTags.add(tag);
      flush(); cur = tag; buf = [m[2]]; return;
    }
    if (cur === null) { if (line.trim()) docParts.push(line); return; }   /* 字段外的自由正文行 → 正文 */
    if (line.trim() === '' && !KNOWN_TAGS.includes(cur)) { flush(); cur = null; buf = []; return; }
    buf.push(line);   /* 已识别的 描述/正文：空行也是内容，保留段落分隔 */
  });
  flush();
  if (desc) node.desc = desc;
  if (docParts.length) node.doc = docParts.join('\n');
  node._hasBodyTag = hadBodyTag;   /* 标记原始 .md 是否含 #正文： 标签（nodeToMd 不会把它写入 frontmatter） */
  return node;
}
/* 实体（设定库）在 vault 里的根目录名。以 `_` 开头表示「灵框的系统目录，不是一条时间线」——
   `scanWorldDir` / `vault:scan` 会把它单独当实体读，不会把它算成时间线。 */
const ENTITY_DIR = '_设定';

/* ── 实体序列化：Entity <-> .md（frontmatter 存 id/name/type + 全部字段，正文用 #正文： 标签）──
   与节点同构：字段写进 frontmatter（Obsidian 双向可读），正文写进 body。 */
/* 演变（版本历史）段落。**为什么用 ```json 围栏而不是 frontmatter**：
   Obsidian 的属性面板只认扁平键值，嵌套数组塞 frontmatter 既不好读、也不好写回；
   围栏里的 JSON 能原样往返 —— 历史数据"一个字节都别丢"比"看着好看"重要。
   解析失败（用户在外部手改坏了）时走 `_framesRaw` 原样带回，绝不把历史写没。
   ⚠️ 第一百四十八轮：段落的**生成**搬去 `md-doc.js` 的 `framesBody()`（同样一条规则，一处实现）。
   节点/实体的「对象 → 文本」也整个搬走了（`applyNodeMd` / `applyEntityMd`）—— 这里不再保留
   从零序列化的第二条路，免得两条路写出两种字节。 */
/* 解析 `#演变：` 段（已连同标记行一起切下来）。JSON 读不出来就标记 broken + 留原文。 */
function parseFrames(raw, e) {
  const text = String(raw || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const m = text.match(/```[a-zA-Z]*\s*\n([\s\S]*?)\n```/);
  let arr = null;
  try {
    const v = JSON.parse(m ? m[1] : text.replace(/^#\s*演变\s*[：:]\s*$/, '').trim());
    if (Array.isArray(v)) arr = v;
  } catch { arr = null; }
  const ok = (arr || []).filter((f) => f && typeof f.nodeId === 'string' && f.nodeId && f.patch && typeof f.patch === 'object');
  if (!arr || ok.length !== arr.length) {
    /* 认不出来就**原样保留**（下次写盘照抄这段），并说一声：宁可界面暂时没有历史，也不能把历史写没 */
    e._framesBroken = true;
    e._framesRaw = text;
    console.warn(`[lingkuang] 实体「${e.name ?? ''}」的 #演变： 段解析失败，已原样保留（不覆盖、不清空）`);
    return;
  }
  if (ok.length) e.frames = ok;
}
function mdToEntity(text) {
  const { fm, rest: restAll } = parseFm(text);
  /* 先切掉 `#演变：` 段：它排在正文后面，不切的话正文解析会把整段 JSON 当成正文的一部分 */
  const all = String(restAll ?? '').replace(/\r\n/g, '\n').split('\n');
  const evIdx = all.findIndex((l) => /^#\s*演变\s*[：:]\s*$/.test(l.trim()));
  const rest = (evIdx === -1 ? all : all.slice(0, evIdx)).join('\n');
  const e = {};
  if (fm.id !== undefined) e.id = fm.id;
  if (fm.name !== undefined) e.name = fm.name;
  if (fm.type !== undefined) e.type = fm.type;
  const FIXED = ['id', 'name', 'type'];
  const props = {};
  Object.entries(fm).forEach(([k, v]) => { if (FIXED.includes(k) || mdDoc.PRESERVE_KEYS.has(k)) return; if (v !== undefined && v !== null) props[k] = parseProp(v); });
  if (Object.keys(props).length) e.properties = props;
  /* 正文：只认 `#正文：` 标签后的内容（没有标签就把整段当正文，兼容手写的 .md） */
  const lines = rest.split('\n');
  const idx = lines.findIndex((l) => /^#\s*正文\s*[：:]\s*$/.test(l.trim()));
  e.doc = (idx === -1 ? lines : lines.slice(idx + 1)).join('\n').trim();
  if (evIdx !== -1) parseFrames(all.slice(evIdx).join('\n'), e);
  return e;
}

function nodePath(wsName, tlName, n) {
  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_');
  /* kind 文件夹层：世界观/时间线/kind文件夹/节点.md（kind 缺省归「事件」） */
  const kindDir = n && n.kind ? safe(n.kind) : '事件';
  /* ⚠️ 必须走 WORLD_ROOT（= `<vault>/<worldsBase>/<世界>`），不能直接拼 VAULT_DIR：
     第一百六十轮实测，库的读法设了 `worldsBase` 之后，**扫描**按 base 读、**写盘**却还写在
     vault 根 —— 用户新建/编辑的节点全落在 `<vault>/<世界>/…`，下一次回扫（按 base 读）看不见，
     于是「标尺消失、时间轴没了，但还能创建节点」：节点真的写进去了，只是写到了扫不到的地方。 */
  return path.join(WORLD_ROOT(String(wsName || '')), safe(tlName), kindDir, safe(n.title) + '.md');
}

/* 清理旧的两层残留：删除「时间线直接层」中、同 id 已在类型文件夹（事件/角色/...）有副本的旧 .md，保留类型文件夹版。
   这是迁移到「文件夹=格式」结构后的历史遗留清理，只在确有重复副本时删除，绝不误删唯一文件。 */
function cleanupStaleVaultFiles() {
  try {
    const root = WORLDS_DIR();
    if (!fs.existsSync(root)) return;
    for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ws.isDirectory() || ws.name.startsWith('.')) continue;   /* 跳过 .trash 等隐藏目录 */
      const wsDir = path.join(root, ws.name);
      for (const tl of fs.readdirSync(wsDir, { withFileTypes: true })) {
        if (!tl.isDirectory() || tl.name.startsWith('.')) continue;
        const tlDir = path.join(wsDir, tl.name);
        /* 收集类型文件夹内所有节点 id，及其所在文件 */
        const idsInKinds = new Set();
        const fileById = new Map();
        for (const sub of fs.readdirSync(tlDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          for (const f of fs.readdirSync(path.join(tlDir, sub.name))) {
            if (!f.endsWith('.md')) continue;
            const p = path.join(tlDir, sub.name, f);
            const n = mdToNode(fs.readFileSync(p, 'utf8'));
            if (n && n.id) { idsInKinds.add(n.id); fileById.set(n.id, p); }
          }
        }
        /* 时间线直接层的旧 .md：若 id 已在类型文件夹有副本 → 删除（保留文件夹版） */
        for (const f of fs.readdirSync(tlDir)) {
          if (!f.endsWith('.md')) continue;
          const stalePath = path.join(tlDir, f);
          const n = mdToNode(fs.readFileSync(stalePath, 'utf8'));
          if (n && n.id && idsInKinds.has(n.id) && fileById.get(n.id) !== stalePath) {
            fs.rmSync(stalePath, { force: true });
          }
        }
        /* 清除旧的 kind 行：kind 由所在文件夹名决定，frontmatter 不再存 kind（Obsidian 重写也会保留旧 kind，灵框主动清一次） */
        const stripKind = (dir) => {
          for (const f of fs.readdirSync(dir)) {
            if (!f.endsWith('.md')) continue;
            const p = path.join(dir, f);
            const raw = fs.readFileSync(p, 'utf8');
            if (!/^kind:(\s|$)/m.test(raw)) continue;
            const node = mdToNode(raw);
            if (!node) continue;
            /* 第一百四十八轮：**合进**原文（只删那条 kind 行），不再整文件重写 ——
               否则用户自己加的小节/说明会在启动清理里被抹掉。 */
            const next = applyNodeMd(raw, node);
            if (next !== raw) fs.writeFileSync(p, next, 'utf8');
          }
        };
        for (const sub of fs.readdirSync(tlDir, { withFileTypes: true })) {
          if (sub.isDirectory()) stripKind(path.join(tlDir, sub.name));
          else if (sub.name.endsWith('.md')) stripKind(tlDir);
        }
      }
    }
  } catch (e) { /* 清理失败不影响启动 */ }
}

function createWindow() {
  /* 测试后门（与 LINGKUANG_TEST_DATA 同性质，只认环境变量、不影响正常启动）：
     LINGKUANG_TEST_WINDOW_POS="1920,0"  把窗口开在指定屏幕/位置（如在副屏做验证，主屏不受扰）
     LINGKUANG_TEST_WINDOW_SIZE="1100,700" 指定窗口尺寸
     LINGKUANG_TEST_WINDOW_NOFOCUS=1       不抢焦点（showInactive，主屏看视频时不被切走） */
  const parsePair = (s) => String(s || '').split(',').map((v) => parseInt(v, 10));
  const pos = parsePair(process.env.LINGKUANG_TEST_WINDOW_POS);
  const size = parsePair(process.env.LINGKUANG_TEST_WINDOW_SIZE);
  const hasPos = pos.length === 2 && pos.every(Number.isFinite);
  const hasSize = size.length === 2 && size.every(Number.isFinite);
  const noFocus = !!process.env.LINGKUANG_TEST_WINDOW_NOFOCUS;
  const win = new BrowserWindow({
    width: hasSize ? size[0] : 1440,
    height: hasSize ? size[1] : 900,
    ...(hasPos ? { x: pos[0], y: pos[1] } : {}),
    ...(noFocus ? { show: false } : {}),
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#c5c2ba',
    title: '灵框 LingKuang v3',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWin = win;
  if (noFocus) win.showInactive();
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, 'app-dist', 'index.html'));
  }
  /* F12 toggles DevTools — handy for dragging/eyeballing element positions
     (menu bar was removed, so the default accelerator is gone) */
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win.webContents.toggleDevTools();
      e.preventDefault();
    }
  });
}

/* ══════════ 备份 / 恢复基础设施 ═══════════════════════════════
   两个受管数据文件：
     data → worldbuilding.json（世界观，DATA_FILE()）
     lib  → character_lib.json（角色词库，LIB_FILE()；缺省回落到随包只读种子 LIB_SEED()）
   每个文件在同一目录下有三类可恢复副本：
     <base>.backup-0/1/2.json        自动轮换：每次保存前把现有文件推进去
     <base>.bak-corrupt-<ts>.json    解析失败时逐字节另存（绝不覆盖，保命用）
     <base>.bak-manual-<ts>.json     用户手动「立即备份」
     <base>.bak-prerestore-<ts>.json 恢复/导入前给「当前文件」留的快照
   备份失败一律不挡正常保存——为了备份把保存搞挂是本末倒置。 */
const BACKUP_KEEP = 3;
const BACKUP_TARGETS = {
  data: { label: '世界观数据', file: () => DATA_FILE() },
  lib: { label: '角色词库', file: () => LIB_FILE(), seed: () => LIB_SEED() },
};
const backupBase = (file) => path.basename(file).replace(/\.json$/, '');
/** 时间戳沿用机器上已有副本的命名：YYYYMMDD-HHMMSS */
function backupStamp(d = new Date()) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}
/** 不覆盖的落点：同秒重名自动加 -2 / -3 … */
function uniqueBackupPath(dir, base, kind) {
  const stamp = backupStamp();
  let dest = path.join(dir, `${base}.bak-${kind}-${stamp}.json`);
  for (let i = 2; fs.existsSync(dest) && i < 1000; i++) {
    dest = path.join(dir, `${base}.bak-${kind}-${stamp}-${i}.json`);
  }
  return dest;
}
/** 把现有文件逐字节另存为副本（kind: corrupt | manual | prerestore），返回落点；无源/失败 → '' */
function preserveFile(file, kind) {
  try {
    if (!file || !fs.existsSync(file)) return '';
    const dest = uniqueBackupPath(path.dirname(file), backupBase(file), kind);
    fs.copyFileSync(file, dest);
    return dest;
  } catch (e) { return ''; }
}
/** 自动轮换：现有文件 → .backup-0，旧 0/1 依次后移，最老的丢弃 */
function rotateBackups(file) {
  try {
    if (!file || !fs.existsSync(file)) return;
    const dir = path.dirname(file);
    const slot = (n) => path.join(dir, `${backupBase(file)}.backup-${n}.json`);
    if (fs.existsSync(slot(BACKUP_KEEP - 1))) fs.rmSync(slot(BACKUP_KEEP - 1), { force: true });
    for (let i = BACKUP_KEEP - 2; i >= 0; i--) {
      if (fs.existsSync(slot(i))) fs.copyFileSync(slot(i), slot(i + 1));
    }
    fs.copyFileSync(file, slot(0));
  } catch (e) { /* 备份失败不挡保存 */ }
}
/** 列出某个受管文件的全部可恢复项（当前 / 自动轮换 / 损坏存档 / 手动 / 恢复前快照 / 出厂种子） */
function listBackups(target) {
  const t = BACKUP_TARGETS[target];
  if (!t) return { ok: false, error: '未知目标' };
  const file = t.file();
  const dir = path.dirname(file);
  const base = backupBase(file);
  const entries = [];
  const push = (kind, label, p, restorable) => {
    try {
      const st = fs.statSync(p);
      entries.push({ kind, label, path: p, name: path.basename(p), bytes: st.size, mtime: st.mtimeMs, restorable });
    } catch (e) { /* 列不到的项跳过 */ }
  };
  if (fs.existsSync(file)) push('current', '当前', file, false);
  for (let i = 0; i < BACKUP_KEEP; i++) {
    const p = path.join(dir, `${base}.backup-${i}.json`);
    if (fs.existsSync(p)) push('auto', `自动备份 ${i + 1}`, p, true);
  }
  try {
    const KINDS = [['corrupt', '损坏存档'], ['manual', '手动备份'], ['prerestore', '恢复前快照']];
    for (const n of fs.readdirSync(dir)) {
      for (const [kind, label] of KINDS) {
        if (n.startsWith(`${base}.bak-${kind}-`)) push(kind, label, path.join(dir, n), true);
      }
    }
  } catch (e) { /* 目录读不了就只列已知项 */ }
  if (t.seed && fs.existsSync(t.seed())) push('builtin', '出厂词库（随包）', t.seed(), true);
  entries.sort((a, b) => b.mtime - a.mtime);
  return { ok: true, target, label: t.label, file: fs.existsSync(file) ? file : '', entries };
}

/** 数据文件损坏 → 原生对话框（这种事不该被错过）。带「打开所在文件夹」，
    省得用户自己去翻 %APPDATA%。 */
function notifyCorruptData(label, fileName, corruptPath, bytes, err) {
  try {
    const opts = {
      type: 'error',
      title: '数据文件损坏',
      message: `${fileName} 读不出来（${bytes} 字节）`,
      detail: [
        `（${label}）原因：${err && err.message ? err.message : String(err)}`,
        corruptPath ? `为避免被覆盖，损坏内容已原样另存为：\n${corruptPath}` : '另外保存失败——请立刻手动备份该文件，否则会被覆盖。',
        '本次运行已暂停自动保存（灵框窗口顶部有常驻提示），所以在你去恢复之前，原文件不会再被写一次。',
        '你原来的内容没有被删除，就在上面那个副本里。也可以开灵框的「备份管理」，从副本一键恢复。'
      ].join('\n\n'),
      buttons: corruptPath ? ['打开所在文件夹', '知道了'] : ['知道了'],
      defaultId: 0,
      noLink: true
    };
    const p = mainWin ? dialog.showMessageBox(mainWin, opts) : dialog.showMessageBox(opts);
    p.then((r) => { if (r.response === 0 && corruptPath) shell.showItemInFolder(corruptPath); }).catch(() => {});
  } catch (e) { /* 提示失败不能挡启动 */ }
}

/* ══ 损坏锁定（dataWriteLock）══════════════════════════════════════════
   解析不了的 worldbuilding.json 绝不能被空数据静默覆盖。
   旧行为：解析失败只回 ok:false → 渲染层 jsonData=null → emptyData() 顶上 →
   400ms 防抖自动落盘把整个文件写成「新世界」。实测：造一个截断的 worldbuilding.json
   启动、不做任何操作，文件就从 296B 变成 369B 的空世界观，界面变成「新世界」、
   零提示零报错；而 .backup-0/1/2 三格轮换会在 3 次保存内把最后一份原文件也挤掉。

   两层护栏：
   ① 先重读再判损 —— 读到的字节解析不了，可能是真损坏，也可能是「恰好读到别人正在写的
      半截文件」（本应用自己的 writeFileSync 就是先截断再写，读它的人会看到中间态）。
      而 preserveFile 拷的是失败那次读**之后**的磁盘现状：2026-08-23 那份 290KB 的
      .bak-corrupt 至今能正常 JSON.parse（见 docs/BUGS.md 第十八轮「一、判损护栏」），
      所以「判损瞬间的字节」和「拷下来的字节」可以不是同一份东西。判损前重读 3 次、
      每次隔 200ms：真损坏必然次次失败，竞态读到的半截几乎必然在下一次就完整了。
   ② 判损即上锁 —— 锁挂在 writeDataFileSync 里，那是 data:save 与 app:flush-sync
      （退出前落盘）**唯一的共用写入口**，所以两条路径同时失效，不存在漏一条的可能。
      上锁期间用户的资产只多不少：损坏文件原样留在原地、副本也在，等他决定。
      两个出口都是显式的：点顶部横幅「继续用新数据」→ data:allow-write 解锁；
      或走「备份管理」恢复（backup:restore / backup:import 不经 writeDataFileSync，
      上锁不影响它们——这正是留给用户的救援通道）。
      读到一份能解析的文件 = 损坏已解决 → 自动解锁，不必让用户记着去点。 */
let dataWriteLock = null;     /* { corruptPath, bytes, error, attempts, at } | null */
const READ_ATTEMPTS = 4;      /* 首次 + 3 次重读 */
const READ_RETRY_MS = 200;

/* ── IPC: read the worldbuilding data file ─────────────────── */
ipcMain.handle('data:load', async () => {
  let raw;
  try {
    raw = fs.readFileSync(DATA_FILE(), 'utf8');
  } catch (e) {
    /* file missing = first run: return nothing, front-end falls back to seed */
    return { ok: false, error: e.code || String(e) };
  }
  let attempts = 0;
  let err = null;
  while (attempts < READ_ATTEMPTS) {
    attempts++;
    try {
      const data = JSON.parse(raw);
      if (dataWriteLock) dataWriteLock = null;   /* 能读 = 损坏已解决（换了文件/已恢复）→ 解锁 */
      return { ok: true, data, attempts };
    } catch (e) {
      err = e;
    }
    if (attempts >= READ_ATTEMPTS) break;
    await new Promise((r) => setTimeout(r, READ_RETRY_MS));
    /* 重读失败（文件被删/被独占）就拿着上一份 raw 继续重试，不把「读不到」当成「没损坏」 */
    try { raw = fs.readFileSync(DATA_FILE(), 'utf8'); } catch (e) { /* 保持上一份 */ }
  }
  const corruptPath = preserveFile(DATA_FILE(), 'corrupt');
  /* 用 Buffer.byteLength 而不是 raw.length：raw.length 是 JS 字符串长度（UTF-16 码元数），
     中文一个字只算 1，和文件真实字节数对不上（曾把 296 字节的文件报成 264 字节）。 */
  const bytes = Buffer.byteLength(raw, 'utf8');
  dataWriteLock = { corruptPath, bytes, error: err && err.message ? err.message : String(err), attempts, at: Date.now() };
  notifyCorruptData('世界观数据', 'worldbuilding.json', corruptPath, bytes, err);
  return { ok: false, error: 'JSON 解析失败：' + (err && err.message ? err.message : String(err)), corruptPath, corrupt: true, locked: true, attempts, bytes };
});

/* 判损状态查询：渲染层顶栏横幅用；也让自动化能断言「确实上了锁」而不是靠差文件推断 */
ipcMain.handle('data:corrupt-state', () => ({ ok: true, locked: !!dataWriteLock, ...(dataWriteLock || {}) }));

/* 「继续用新数据」：用户显式放弃损坏文件里的内容 → 解锁，之后照常落盘 */
ipcMain.handle('data:allow-write', () => {
  const wasLocked = !!dataWriteLock;
  dataWriteLock = null;
  return { ok: true, unlocked: wasLocked };
});

/* ── IPC: 备份管理（列表 / 立即备份 / 恢复 / 导出到文件 / 从文件导入）── */
const showSave = (opts) => (mainWin ? dialog.showSaveDialog(mainWin, opts) : dialog.showSaveDialog(opts));
const showOpen = (opts) => (mainWin ? dialog.showOpenDialog(mainWin, opts) : dialog.showOpenDialog(opts));

ipcMain.handle('backup:list', (e, { target } = {}) => listBackups(target));

ipcMain.handle('backup:create', (e, { target } = {}) => {
  const t = BACKUP_TARGETS[target];
  if (!t) return { ok: false, error: '未知目标' };
  if (!fs.existsSync(t.file())) return { ok: false, error: '还没有可备份的文件' };
  const dest = preserveFile(t.file(), 'manual');
  return dest ? { ok: true, path: dest } : { ok: false, error: '备份失败' };
});

ipcMain.handle('backup:restore', (e, { target, path: src } = {}) => {
  const t = BACKUP_TARGETS[target];
  if (!t) return { ok: false, error: '未知目标' };
  if (typeof src !== 'string' || !src || !fs.existsSync(src)) return { ok: false, error: '来源文件不存在' };
  const file = t.file();
  /* 只接受「同一数据目录下的备份」，不接受任意路径——避免被诱导去覆盖别处的文件 */
  if (path.dirname(path.resolve(src)) !== path.dirname(path.resolve(file))) {
    return { ok: false, error: '只支持从同一数据目录下的备份恢复' };
  }
  const safety = preserveFile(file, 'prerestore');   /* 恢复错了还能回头 */
  rotateBackups(file);
  try {
    fs.copyFileSync(src, file);
    return { ok: true, from: src, safety, bytes: fs.statSync(file).size };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('backup:export', async (e, { target } = {}) => {
  const t = BACKUP_TARGETS[target];
  if (!t) return { ok: false, error: '未知目标' };
  const file = t.file();
  if (!fs.existsSync(file)) return { ok: false, error: '还没有可导出的文件' };
  const r = await showSave({
    title: `导出${t.label}`,
    defaultPath: path.join(app.getPath('documents'), `${backupBase(file)}-${backupStamp()}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  try {
    fs.copyFileSync(file, r.filePath);
    return { ok: true, path: r.filePath };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('backup:import', async (e, { target } = {}) => {
  const t = BACKUP_TARGETS[target];
  if (!t) return { ok: false, error: '未知目标' };
  const r = await showOpen({
    title: `从文件导入${t.label}`,
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, canceled: true };
  const src = r.filePaths[0];
  /* 先校验是合法 JSON 再动现有文件——不能让「导入一个坏文件」反过来把数据毁了 */
  let raw;
  try { raw = fs.readFileSync(src, 'utf8'); } catch (err) { return { ok: false, error: '读不了该文件：' + err.message }; }
  try { JSON.parse(raw); } catch (err) { return { ok: false, error: '不是合法 JSON：' + err.message }; }
  const file = t.file();
  const safety = preserveFile(file, 'prerestore');
  rotateBackups(file);
  try {
    fs.writeFileSync(file, raw, 'utf8');
    return { ok: true, from: src, safety, bytes: Buffer.byteLength(raw, 'utf8') };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* ── 落盘实现（同步版，供 IPC 与退出前 flush 共用）──────────────
   退出前的 flush 走 ipcRenderer.sendSync，必须同步写完再返回：
   异步 IPC 在 beforeunload 之后不保证跑得完，编辑器里没失焦的内容
   和 400ms 防抖还没触发的 store 变化都会随窗口一起消失。 */
function writeDataFileSync(payload) {
  /* 损坏锁定：这里是唯一写入口，锁在这里 = data:save 与 app:flush-sync 一起守住（见 dataWriteLock 注释 ②）。
     抛错而不是静默 return：静默会把「没保存」伪装成「保存成功」，用户以为存上了。 */
  if (dataWriteLock) {
    const e = new Error('数据文件被判为损坏，已暂停写入以免覆盖它——请到「备份管理」恢复，或点窗口顶部横幅的「继续用新数据」放弃它');
    e.locked = true;
    throw e;
  }
  const dir = path.dirname(DATA_FILE());
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  /* 自动备份：写前把现有文件轮换备份，保留 3 份（防误操作/崩溃丢数据） */
  rotateBackups(DATA_FILE());
  fs.writeFileSync(DATA_FILE(), JSON.stringify(payload, null, 2), 'utf8');
}
/* ── 「这个 id 的 .md 在哪儿」索引 ──────────────────────────────
   扫描（`vault:scan`）本来就把每个 `.md` 读了一遍，顺手记下 **id → 它见过的那几个文件路径**，
   零额外 I/O。写盘时按 id 直接找到旧文件删掉，**不必再把目录里每个 .md 读一遍比对** ——
   那是 O(节点数²) 次读盘：`writeAll` 每次自动落盘都会遍历全部节点，几百个节点就是每次落盘几万次读盘。
   值里**含同 id 的全部文件**（不只扫描的赢家）：那些败者同样要清掉，正是「同 id 只留一份」。
   键 = `世界\u0000范围\u0000id`，范围 = 时间线名（节点）或 `_设定`（实体）。
   ⚠️ 索引只是**线索**不是真相：删之前会再解析一遍确认 id（见 `dropVaultFileIfSameId`），
   所以索引半张、过期都不会误删别人的文件（`vault:scan` 开头清空重建）。 */
const vaultFileIndex = new Map();
const vaultIdxKey = (wsName, scope, id) => `${wsName}\u0000${scope}\u0000${id}`;
/** 扫描期登记：这个 id 在这个文件里出现过（同 id 的败者也登记）。wsName 缺省 = 这一趟不登记。 */
function indexVaultFile(wsName, scope, id, p) {
  if (!wsName) return;
  const k = vaultIdxKey(wsName, scope, id);
  const arr = vaultFileIndex.get(k);
  if (!arr) vaultFileIndex.set(k, [p]);
  else if (!arr.includes(p)) arr.push(p);
}

/** 删掉一份「同 id 的旧文件」（`keepPath` 那份留着）。
 *  **必须自己再解析一遍确认 id**：索引与兜底都可能过期，或者那个路径已被用户换成别的节点。
 *  也只删**当前 vault 根目录里**的文件 —— 免得换了 vault 之后拿旧索引去删上一个 vault 的东西。 */
function dropVaultFileIfSameId(p, keepPath, id, parse) {
  if (path.resolve(p) === path.resolve(keepPath)) return false;
  if (!path.resolve(p).startsWith(path.resolve(VAULT_DIR()) + path.sep)) return false;
  let old = null;
  try { old = parse(fs.readFileSync(p, 'utf8')); } catch (e) { return false; }   /* 读不了的旧文件忽略 */
  if (!old || old.id !== id) return false;
  try { fs.rmSync(p, { force: true }); return true; } catch (e) { return false; }   /* 删不掉就算了，下次写盘再试 */
}

/** 删掉这条时间线下**同 id 的旧节点 .md**（`keepPath` 那份留着）。
 *
 *  为什么非要删：节点的「种类」= 它所在的文件夹名（见 nodePath / scanTimelineDir），
 *  所以在应用里换种类 = 把文件搬到另一个文件夹。旧文件夹里那份不走，重扫时同 id 是
 *  **后来者覆盖**（`scanTimelineDir` 里 `nodesById.set(n.id, n)`），readdir 顺序一不合适，
 *  旧文件就会把种类连同字段一起打回旧值 —— 用户看到的是「我改的东西自己变回去了」。
 *
 *  两层（从一次解析起步，不再扫目录）：
 *    ① **索引**：扫描时见过这个 id 的每个文件 —— 改名 / 换种类 / 同 id 两份，全覆盖，O(1)。
 *    ② **兜底**：这条时间线的**其它种类文件夹里同名**的那份。索引冷或过期时（例如刚从回收站恢复、
 *       或重复是扫描之后才在外部冒出来的）还能兜住最常见的那种形状；只 stat，不读内容。
 *  「改名 + 换种类同时发生」也在 ① 的覆盖里，所以不再需要全树扫。 */
function dropStaleNodeFiles(wsName, tlName, node, keepPath) {
  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_');
  /* ① 索引 */
  for (const p of vaultFileIndex.get(vaultIdxKey(wsName, tlName, node.id)) ?? []) {
    dropVaultFileIfSameId(p, keepPath, node.id, mdToNode);
  }
  /* ② 兜底：别的种类文件夹 / 时间线直接层（旧两层结构）里的同名文件 */
  const tlDir = path.join(WORLD_ROOT(String(wsName || '')), safe(tlName));
  const fileName = safe(node.title) + '.md';
  const elsewhere = [path.join(tlDir, fileName)];
  try {
    for (const e of fs.readdirSync(tlDir, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) elsewhere.push(path.join(tlDir, e.name, fileName));
    }
  } catch (e) { /* 时间线目录还不存在：没有旧文件可清 */ }
  for (const p of elsewhere) if (fs.existsSync(p)) dropVaultFileIfSameId(p, keepPath, node.id, mdToNode);
}

/** 写一个节点 .md：**对着磁盘上那份改**（`md-doc.js` 的合并器），没变就不写。
 *  为什么不能整文件重写：用户的库是他的文件（`docs/PRODUCT-DECISION-2026-11-28.md` §3），
 *  重写会把 tags、自己加的小节、空行、CRLF 全部抹平；而「没变就不写」还顺带掐掉了
 *  mtime 抖动 → vault watcher 自激 → 又一轮回扫的老循环。 */
function writeVaultNodeSync(wsName, tlName, node) {
  /* 索引里的节点：它没有自己的文件，写回 = 改 `时间线.md` 里的那一行 */
  if (node && node.indexFile) { writeIndexNodeSync(node); return; }
  const target = nodePath(wsName, tlName, node);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  dropStaleNodeFiles(wsName, tlName, node, target);
  const prev = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  const next = applyNodeMd(prev, node);
  if (next !== prev) fs.writeFileSync(target, next, 'utf8');
  /* 写完了：这个 id 现在住在这儿（收窄到一份；扫描期仍会登记同 id 的全部文件） */
  vaultFileIndex.set(vaultIdxKey(wsName, tlName, node.id), [target]);
}

/** 实体的 .md 路径：<世界>/_设定/<类型>/<名字>.md */
function entityPath(wsName, typeName, e) {
  return path.join(WORLD_ROOT(wsName), ENTITY_DIR, safeName(typeName || '未分类'), safeName(e.name) + '.md');
}
/** 实体根目录里的全部 .md 路径（`.trash` 等隐藏目录不算）。 */
function entityFiles(wsName) {
  const root = path.join(WORLD_ROOT(wsName), ENTITY_DIR);
  const out = [];
  if (!fs.existsSync(root)) return out;
  for (const t of fs.readdirSync(root, { withFileTypes: true })) {
    if (!t.isDirectory() || t.name.startsWith('.')) continue;
    const tDir = path.join(root, t.name);
    for (const f of fs.readdirSync(tDir)) if (f.endsWith('.md')) out.push(path.join(tDir, f));
  }
  return out;
}
/** 删掉这个世界里**同 id 的旧实体 .md**（`keepPath` 那份留着）。结构与理由同 dropStaleNodeFiles
 *  （实体侧「换类型」= 搬到另一个类型文件夹，残留会让 typeId 每次回扫被打回原值）：
 *  ① **索引**按 id：改名 / 换类型 / 同 id 两份全覆盖，O(1)；
 *  ② **兜底**：**别的类型文件夹里同名**的那份（索引冷或过期时兜住换类型这一种形状）。 */
function dropStaleEntityFiles(wsName, entity, keepPath) {
  /* ① 索引 */
  for (const p of vaultFileIndex.get(vaultIdxKey(wsName, ENTITY_DIR, entity.id)) ?? []) {
    dropVaultFileIfSameId(p, keepPath, entity.id, mdToEntity);
  }
  /* ② 兜底：别的类型文件夹里的同名文件（同类型目录那份由索引负责，这里不重复读） */
  const fileName = safeName(entity.name) + '.md';
  const dir = path.dirname(keepPath);
  for (const p of entityFiles(wsName)) {
    if (path.dirname(p) === dir || path.basename(p) !== fileName) continue;
    dropVaultFileIfSameId(p, keepPath, entity.id, mdToEntity);
  }
}

/** 写一个实体 .md：同上（合并 + 没变不写）。
 *  ⭐ 第一百五十一轮：**导入来的笔记**（`importPath`）写回它原来那份文件 —— 不搬到 `_设定/`、
 *  不塞 `id:`、不删用户自己的 frontmatter 键（`keepUnknown`）。 */
function writeVaultEntitySync(wsName, typeName, entity) {
  if (entity && entity.importPath) {
    const target = path.join(VAULT_DIR(), entity.importPath);
    if (!fs.existsSync(target)) return;
    const prev = fs.readFileSync(target, 'utf8');
    const next = applyImportedEntity(prev, entity);
    if (next !== prev) fs.writeFileSync(target, next, 'utf8');
    return;
  }
  const target = entityPath(wsName, typeName, entity);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  dropStaleEntityFiles(wsName, entity, target);
  const prev = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  const next = applyEntityMd(prev, entity, typeName);
  if (next !== prev) fs.writeFileSync(target, next, 'utf8');
  vaultFileIndex.set(vaultIdxKey(wsName, ENTITY_DIR, entity.id), [target]);
}

/* ── IPC: write the worldbuilding data file ────────────────── */
ipcMain.handle('data:save', (e, payload) => {
  try {
    writeDataFileSync(payload);
    return { ok: true };
  } catch (err) {
    /* 上锁不是故障而是有意为之：单列 locked 让渲染层/自动化能区分「写失败」与「故意不写」 */
    if (err && err.locked) return { ok: false, locked: true, error: String(err.message) };
    return { ok: false, error: String(err) };
  }
});

/** 路径安全化：vault 的目录/文件名不能含 Windows 非法字符（与 nodePath 的规则一致）。 */
function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '_');
}

/* vault 根目录下**不属于世界观**的保留目录：.trash（回收站）、assets（导入的图片）、
   `_原始`（第一百五十八轮：导入散文件时留下的原件，进 vault 时放在**世界父目录**下的这一层）。
   扫描必须跳过，否则它们会被列成空世界（.trash 靠 startswith('.') 挡，其余靠这张表）。 */
const VAULT_RESERVED = new Set(['.trash', 'assets', ENTITY_DIR, '_原始']);
const isReservedDir = (name) => name.startsWith('.') || VAULT_RESERVED.has(name);

/** 扫描一个时间线目录 → 节点数组（按 id 去重）。
 *  节点可能落在两处：时间线直接层（旧两层结构，kind 缺省「事件」）与类型文件夹层（kind = 文件夹名）；
 *  同 id 以类型文件夹版为准。vault:scan 与回收站恢复共用这一份遍历逻辑。 */
/** 扫描一个时间线目录 → 节点数组（按 id 去重）。
 *  节点可能落在两处：时间线直接层（旧两层结构，kind 缺省「事件」）与类型文件夹层（kind = 文件夹名）；
 *  同 id 以类型文件夹版为准。vault:scan 与回收站恢复共用这一份遍历逻辑（恢复那趟不传 wsName = 不登记索引）。
 *  顺带把**每个**解析到的 (id → 文件路径) 登记进 `vaultFileIndex`（含同 id 的败者），
 *  写盘时才能按 id O(1) 找旧文件删 —— 见该索引入口的注释。 */
/** 索引模式（第一百四十九轮）：`<时间线>/时间线.md` 或 `<世界>/时间线.md` 一行一条。
 *  命中就用**那些行**当这条时间线的全部节点（不再去扫 `种类/标题.md`）。 */
const INDEX_FILE_NAMES = ['时间线.md', 'timeline.md'];

/** 找一个目录里的索引文件（先试与目录/时间线同名的那个，再试固定名） */
function findIndexFile(dir, tlName) {
  const cands = [];
  if (tlName) cands.push(path.join(dir, safeName(tlName) + '.md'));
  for (const n of INDEX_FILE_NAMES) cands.push(path.join(dir, n));
  for (const p of cands) if (fs.existsSync(p)) return p;
  return null;
}

/** 世界目录里所有 `.md` 的「文件名（不含扩展名）→ 路径」表。索引行末的 `[[标题]]` 靠它找到那个笔记。
 *  只收**先见到的那个**（同名多份时按目录遍历顺序），深度 3 层、跳过 `assets` 与隐藏目录。 */
function buildDocIndex(wsDir) {
  const byName = new Map();
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { return; }
    for (const ent of ents) {
      if (ent.name.startsWith('.')) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < 3 && ent.name !== 'assets') walk(p, depth + 1);
        continue;
      }
      if (!ent.name.endsWith('.md')) continue;
      const base = ent.name.replace(/\.md$/, '');
      if (!byName.has(base)) byName.set(base, p);
    }
  };
  walk(wsDir, 0);
  return byName;
}

/** 索引文件的正文行 → 节点数组。没有 dated 行就返回 null（= 不是索引模式）。
 *  轻节点：一行一条，属性只有年份 / 标题。
 *  重节点（行末 `[[链接]]`）：**正文从那个笔记里读**（`linkedFile`），写回也写到那边。 */
function nodesFromIndexFile(file, wsName, tlName, wsDir) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return null; }
  const doc = mdIndex.parseIndex(text);
  const dated = doc.entries.filter((e) => e.kind === 'dated');
  if (!dated.length) return null;
  const docIndex = dated.some((e) => e.link) ? buildDocIndex(wsDir || path.dirname(file)) : null;
  const used = new Map();
  return dated.map((e) => {
    /* 同标题两条（一个文件里真会有人这么写）时给后一条加后缀，别让 id 撞 */
    let id = mdIndex.stableId(tlName + '|' + e.title);
    const n = (used.get(id) ?? 0) + 1;
    used.set(id, n);
    if (n > 1) id += '-' + n;
    const node = {
      id,
      title: e.title,
      year: e.start,
      precision: 'year',
      type: 'world_event',
      kind: '事件',
      desc: '',
      doc: '',
      /* 写回用：主进程据此改**那一行**，而不是写一个节点文件 */
      indexFile: file,
      indexLine: e.line,
      indexTitle: e.title,
    };
    if (e.end !== undefined && e.end !== null && e.end !== e.start) node.endYear = e.end;
    if (e.link) node.indexLink = e.link;
    if (e.note) node.indexNote = e.note;

    /* 重节点：把行末那个 `[[链接]]` 指到的笔记读进来（正文 / 描述 / 字段），写回也走它 */
    if (e.link && docIndex) {
      const base = String(e.link).split(/[\\/]/).pop().replace(/\.md$/, '');
      const linked = docIndex.get(base);
      if (linked && path.resolve(linked) !== path.resolve(file)) {
        node.linkedFile = linked;
        try {
          const raw = fs.readFileSync(linked, 'utf8');
          if (linked.includes(path.sep + ENTITY_DIR + path.sep)) {
            const ent = mdToEntity(raw);
            if (ent) {
              node.entityId = ent.id;
              node.desc = String(ent.doc || '').split('\n')[0].slice(0, 160);
            }
          } else {
            const ln = mdToNode(raw);
            if (ln) {
              if (ln.id) node.linkedNodeId = ln.id;
              node.desc = ln.desc ?? '';
              node.doc = ln.doc ?? '';
              if (ln.properties) node.properties = ln.properties;
            }
          }
        } catch (err) { /* 读不了就当纯轻节点 */ }
      }
    }
    return node;
  });
}

/** 索引节点写回。两件事，各自只动自己那一处：
 *  ① 行末 `[[链接]]` 指到的那个笔记 → 正文 / 描述写**那边**（`keepUnknown`：那份文件不是灵框拥有的）；
 *  ② 索引里那一行 → 年份 / 标题。返回是否真的改了文件。 */
function writeIndexNodeSync(node) {
  let changed = false;

  /* ① 链接的笔记 */
  if (node.linkedFile && fs.existsSync(node.linkedFile)) {
    const prev = fs.readFileSync(node.linkedFile, 'utf8');
    const next = renderLinkedBody(prev, node);
    if (next !== null && next !== prev) {
      fs.writeFileSync(node.linkedFile, next, 'utf8');
      changed = true;
    }
  }

  /* ② 索引里那一行 */
  const file = node.indexFile;
  if (file && fs.existsSync(file)) {
    const prev = fs.readFileSync(file, 'utf8');
    const next = mdIndex.applyNodeToIndex(prev, node);
    if (next.changed) {
      fs.writeFileSync(file, next.text, 'utf8');
      changed = true;
    }
  }
  return changed;
}

/** 把「灵框里这个节点的正文」写进链接的那个笔记。两种形状：
 *  · 已经带 `#正文：` 段（灵框管过的节点文件）⇒ 走 `applyNodeMd`，只动那一段；
 *  · 还是用户自己的散文（没有 `#正文：` 段）⇒ **整段正文替换**（读的时候整段就是 doc，
 *    写回去也整段替换 —— 不会在原文上面再长出一份 `#正文：` 副本）。
 *  返回新文本；没什么可写时返回 null。 */
function renderLinkedBody(prev, node) {
  if (node.linkedFile && node.linkedFile.includes(path.sep + ENTITY_DIR + path.sep)) return null;   /* 实体文件：不在这里写 */
  const hasBodyTag = /^#{1,6}[ \t]*正文[ \t]*[：:][ \t]*$/m.test(prev);
  if (hasBodyTag) {
    let ln = null;
    try { ln = mdToNode(prev); } catch (err) { ln = null; }
    const target = {
      id: ln && ln.id ? ln.id : undefined,
      doc: node.doc ?? (ln && ln.doc) ?? '',
      desc: node.desc ?? (ln && ln.desc) ?? '',
    };
    return applyNodeMd(prev, target, { keepUnknown: true });
  }
  return replaceWholeBody(prev, node.doc);
}

/** 删索引节点 = 删那一行。删之前把整份文件快照进 `.trash`（孤儿项，回收站里找得回）。 */
function deleteIndexNodeSync(node) {
  const file = node.indexFile;
  if (!file || !fs.existsSync(file)) return 0;
  const prev = fs.readFileSync(file, 'utf8');
  const doc = mdIndex.parseIndex(prev);
  const e = mdIndex.findEntry(doc, { title: node.indexTitle || node.title, line: node.indexLine });
  if (!e) return 0;
  try {
    const d = TRASH_DIR();
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(file, path.join(d, `${Date.now()}-${path.basename(file)}`));
  } catch (err) { /* 快照失败不该挡住删除本身 */ }
  mdIndex.removeEntry(doc, doc.entries.indexOf(e));
  fs.writeFileSync(file, mdIndex.renderIndex(doc), 'utf8');
  return 1;
}

function scanTimelineDir(tlDir, wsName, tlName) {
  /* 索引模式优先：目录里有 `时间线.md`（或与时间线同名的那份）⇒ 它就是这条时间线的节点表 */
  const idxFile = findIndexFile(tlDir, tlName);
  if (idxFile) {
    const nodes = nodesFromIndexFile(idxFile, wsName, tlName, path.dirname(tlDir));
    if (nodes) return nodes;
  }
  const nodesById = new Map();
  for (const f of fs.readdirSync(tlDir)) {
    if (!f.endsWith('.md')) continue;
    const p = path.join(tlDir, f);
    const n = mdToNode(fs.readFileSync(p, 'utf8'));
    if (n && n.id) {
      indexVaultFile(wsName, tlName, n.id, p);
      if (!n.title) n.title = f.replace(/\.md$/, '');
      if (!n.kind) n.kind = '事件';
      nodesById.set(n.id, n);
    }
  }
  for (const sub of fs.readdirSync(tlDir, { withFileTypes: true })) {
    if (!sub.isDirectory() || sub.name.startsWith('.')) continue;
    const subDir = path.join(tlDir, sub.name);
    for (const f of fs.readdirSync(subDir)) {
      if (!f.endsWith('.md')) continue;
      const p = path.join(subDir, f);
      const n = mdToNode(fs.readFileSync(p, 'utf8'));
      if (n && n.id) {
        indexVaultFile(wsName, tlName, n.id, p);
        if (!n.title) n.title = f.replace(/\.md$/, '');
        n.kind = sub.name;
        nodesById.set(n.id, n);
      }
    }
  }
  return [...nodesById.values()];
}

/** 扫描一个世界观目录 → `{ timelines, categories }`（跳过隐藏目录与实体根目录 `_设定`）。
 *  **空的时间线也要收（nodes: []）**：vault 的目录结构才是「这个世界有几条时间线」的依据，
 *  节点只是内容。过去只收「有节点的」时间线/世界，后果是：删掉一条时间线里的最后一个节点后，
 *  重扫结果里连这条时间线、这个世界都不存在了 —— 而渲染层是 `d.worldsets = 扫描结果` 整体替换，
 *  于是整个世界（地图/实体/循环/剧情线/自定义历法）当场从界面消失，并被随后的自动落盘写进 JSON。
 *
 *  ⭐ 第一百五十一轮：**分类目录不再冒充时间线**。别人的 Obsidian 库里 `历史/`、`地理/`、`角色/`
 *  是分类，不是时间线 —— 判据是里面的 `.md` **没有一个带 `id`**（灵框写的节点文件才有 id）。
 *  这些笔记按目录名当**实体类型**进设定库（`importPath` 记住它原来住哪，写回就写回那份文件）。 */
function scanWorldDir(wsDir, wsName) {
  const timelines = {};
  const categories = {};
  for (const d of fs.readdirSync(wsDir, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('.') || d.name === ENTITY_DIR) continue;
    const dir = path.join(wsDir, d.name);
    /* ① 目录里有索引文件 ⇒ 这条时间线是「一行一条」的 */
    const idxFile = findIndexFile(dir, d.name);
    if (idxFile) {
      const nodes = nodesFromIndexFile(idxFile, wsName, d.name, wsDir);
      if (nodes) { timelines[d.name] = nodes; continue; }
    }
    /* ② 目录里的 .md 有没有一个带 id（灵框写的节点文件）。
       ⭐ 第一百五十四轮：**再往下一层也看** —— 别人的分类目录常常再分一层
       （`历史/战役/白色国王之战.md`）。只收一层的话，那些笔记在设定库里根本不存在。 */
    const files = [];
    const collectMd = (dirPath, depth) => {
      let ents = [];
      try { ents = fs.readdirSync(dirPath, { withFileTypes: true }); } catch (err) { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(dirPath, e.name);
        if (e.isDirectory()) { if (depth < 1 && e.name !== 'assets') collectMd(p, depth + 1); continue; }
        if (e.name.endsWith('.md')) files.push(p);
      }
    };
    collectMd(dir, 0);
    let hasNodeFile = false;
    const imports = [];
    for (const p of files) {
      let raw;
      try { raw = fs.readFileSync(p, 'utf8'); } catch (err) { continue; }
      let n = null;
      try { n = mdToNode(raw); } catch (err) { n = null; }
      if (n && n.id) { hasNodeFile = true; break; }
      imports.push({ file: path.basename(p), path: p, raw });
    }
    if (hasNodeFile) { timelines[d.name] = scanTimelineDir(dir, wsName, d.name); continue; }
    /* ③ 一个 id 都没有 ⇒ 分类目录：里面的笔记当实体（类型 = 目录名） */
    if (imports.length) { categories[d.name] = importsToEntities(imports); continue; }
    /* ④ 一个 `.md` 都没有 ⇒ **空时间线**（nodes: []），不能当"没看见"跳过。
       第一百六十轮用户实测「标尺消失、时间轴没了」：删掉一条时间线的最后一个节点后，
       `<世界>/<时间线>/事件/` 只剩空目录，这一档原来直接 continue ⇒ 扫描结果里没有这条时间线
       ⇒ 渲染层整份替换 worldsets ⇒ 页签、标尺、轴线一起消失（而"新建节点"照样能用，
       因为那走的是 store 里还在的世界）。目录还在 = 这条时间线还在。 */
    timelines[d.name] = [];
  }
  /* 世界根上的 `时间线.md`（整库搬进来的那种库 —— 用户的 `设定/第一世界/时间线.md` 就是这样）：
     它是**一条**时间线，名字固定叫「时间线」。没有子目录的库因此也能有轴。 */
  if (!timelines['时间线']) {
    const rootIdx = findIndexFile(wsDir, null);
    if (rootIdx) {
      const nodes = nodesFromIndexFile(rootIdx, wsName, '时间线', wsDir);
      if (nodes) timelines['时间线'] = nodes;
    }
  }
  return { timelines, categories };
}

/** 库内路径的稳定短 id：同一份文件每次扫描都是同一个 id（改内容不改名 ⇒ id 不变）。 */
function importId(rel) {
  let h = 5381;
  const s = String(rel);
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 'imp-' + h.toString(36);
}

/** 分类目录里的笔记 → 实体数组。**不写 frontmatter id**：id 由路径算，
 *  这样灵框永远不会往用户的笔记里塞一个它自己才认识的键。
 *
 *  ⭐ 第一百五十四轮：正文里那种 `- 种族：普兽` 的字段行也读进 `properties`（用户库里 123 个文件、
 *  853 行是这么写的，不读的话设定库里这些字段一片空白）。
 *  ⚠️ **只读**：写回是整段正文替换，这些字段不会被写回文件 —— 在灵框里改它们，下次回扫会变回原样。
 *  真要能改，得把 `- 键：值` 那几行单独改写（留给"字段的三种写法"那一轮）。 */
function importsToEntities(list) {
  const out = [];
  for (const it of list) {
    const rel = path.relative(VAULT_DIR(), it.path);
    let n = null;
    try { n = mdToNode(it.raw); } catch (err) { n = null; }
    const e = {
      id: importId(rel),
      name: it.file.replace(/\.md$/, ''),
      doc: (n && n.doc) || '',
      importPath: rel,
    };
    if (n && n.desc) e.desc = n.desc;
    const props = { ...((n && n.properties) || {}) };
    let bodyFields = 0;
    for (const f of mdDoc.bodyFields(e.doc)) {
      bodyFields++;
      if (props[f.key] === undefined && f.value !== '') props[f.key] = f.value;
    }
    if (Object.keys(props).length) e.properties = props;
    if (bodyFields) e.bodyFieldsRead = bodyFields;
    out.push(e);
  }
  return out;
}

/** 扫描一个世界的实体根目录 `_设定/<类型>/*.md` → { 类型名: 实体[] }（按 id 去重）。
 *  实体不存在时间线层级（它们属于整个世界），所以单独一趟。 */
function scanEntityDir(wsDir, wsName) {
  const root = path.join(wsDir, ENTITY_DIR);
  const out = {};
  if (!fs.existsSync(root)) return out;
  for (const t of fs.readdirSync(root, { withFileTypes: true })) {
    if (!t.isDirectory() || t.name.startsWith('.')) continue;
    const tDir = path.join(root, t.name);
    const list = [];
    const seen = new Set();
    for (const f of fs.readdirSync(tDir)) {
      if (!f.endsWith('.md')) continue;
      const p = path.join(tDir, f);
      const e = mdToEntity(fs.readFileSync(p, 'utf8'));
      if (e && e.id) {
        indexVaultFile(wsName, ENTITY_DIR, e.id, p);   /* 同 id 的败者也登记（写盘时要清掉） */
        if (!seen.has(e.id)) {
          if (!e.name) e.name = f.replace(/\.md$/, '');
          e.type = t.name;
          seen.add(e.id);
          list.push(e);
        }
      }
    }
    out[t.name] = list;
  }
  return out;
}

/* ── IPC: 扫描 vault 全部节点 .md（frontmatter + 正文）→ 按世界观/时间线分组；实体另开一路 ── */
ipcMain.handle('vault:scan', () => {
  try {
    const root = WORLDS_DIR();
    /* 索引 = 「上一次扫描看到的样子」，所以每次整张重建：不然删掉/挪走的旧条目会越积越多。
       清空是安全的 —— 每一条都只是**线索**，真删之前还会再解析一遍确认 id（dropVaultFileIfSameId）。 */
    vaultFileIndex.clear();
    if (!fs.existsSync(root)) return { ok: true, worlds: {}, entities: {} };
    const worlds = {};
    const entities = {};
    for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ws.isDirectory() || isReservedDir(ws.name)) continue;   /* .trash / assets 不是世界观 */
      /* 空世界也要收：世界目录存在 = 这个世界存在（见 scanWorldDir 注释） */
      const wsDir = path.join(root, ws.name);
      const scanned = scanWorldDir(wsDir, ws.name);
      worlds[ws.name] = scanned.timelines;
      const ents = scanEntityDir(wsDir, ws.name);
      /* 分类目录（`历史/`、`地理/`…）里的笔记按目录名当实体类型并进设定库 */
      for (const [typeName, list] of Object.entries(scanned.categories)) {
        ents[typeName] = [...(ents[typeName] ?? []), ...list];
      }
      entities[ws.name] = ents;
    }
    return { ok: true, worlds, entities };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ══ 派生索引（vault → index-v1.json）════════════════════════════════════
   一句话：**真相在文件里，它只是缓存**。删掉 / 改坏，下次访问重建，不丢任何用户数据。
   第 1 步只做「双链 / 反链 / 全文搜索 / 关系图」的底座 —— 数据放哪、谁覆盖谁一概不动。
   实现全在 `index-build.js`（纯函数、不 require electron，守卫吃同一份）。

   为什么要落一份到磁盘：手机端要拿快照、下次启动要增量。
   **不进 vault**（不占同步、不进备份），也不参加任何「谁是真相」的争论。 */
function INDEX_FILE() { return path.join(app.getPath('userData'), `index-v${indexBuild.INDEX_VERSION}.json`); }

function readIndexCache() {
  try {
    const idx = JSON.parse(fs.readFileSync(INDEX_FILE(), 'utf8'));
    return idx && idx.v === indexBuild.INDEX_VERSION ? idx : null;
  } catch (e) { return null; }   /* 没有 / 坏了 / 版本变了 —— 都当没有，重建 */
}

function writeIndexCache(idx) {
  try {
    const file = INDEX_FILE();
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(idx), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) { /* 索引存不下不影响任何东西，下次重建 */ }
}

/** 拿到最新索引。文件没变 = 只 stat 不解析（这就是增量的全部意义）。
 *  ⚠️ 任何异常都不许穿出去：索引是附加价值，不能因为它坏掉就让人打不开灵框。 */
function ensureIndex(force) {
  const prev = force ? null : readIndexCache();
  const idx = indexBuild.buildIndex({ root: WORLDS_DIR(), prev, force: !!force });
  const prevCount = prev ? Object.keys(prev.files || {}).length : -1;
  const nowCount = Object.keys(idx.files || {}).length;
  /* 只在「有文件被重新解析 / 文件增删了 / 没有旧缓存」时写盘，
     否则每次查询都碰磁盘（几百个文件的库会变成无谓 IO）。 */
  if (force || !prev || idx.stats.parsed > 0 || nowCount !== prevCount) writeIndexCache(idx);
  return idx;
}

ipcMain.handle('index:status', () => {
  try {
    const idx = ensureIndex(false);
    return { ok: true, stats: idx.stats, builtAt: idx.builtAt, unresolved: idx.unresolved.slice(0, 200) };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('index:get', () => {
  try { return { ok: true, index: ensureIndex(false) }; }
  catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('index:rebuild', () => {
  try {
    const idx = ensureIndex(true);
    return { ok: true, stats: idx.stats, builtAt: idx.builtAt };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('index:search', (e, { q, limit } = {}) => {
  try { return { ok: true, hits: indexBuild.searchIndex(ensureIndex(false), q, limit) }; }
  catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('index:graph', (e, { world } = {}) => {
  try { return { ok: true, graph: indexBuild.graphOf(ensureIndex(false), world) }; }
  catch (err) { return { ok: false, error: String(err) }; }
});

/* ══ 手机远端（第一百七十四轮）════════════════════════════════════════
   手机不是第二份灵框，是这台电脑的遥控器：
     · 读 —— `/api/state` 吐一份索引快照（`index-build.js` 那套，只读）
     · 说 —— `/api/say` 转成 `remote:say` 给渲染进程里**现成的助手**（工具 / 权限 / 写盘全不变），
       过程与回复再原路流回手机
   这里**不写任何用户数据**：写盘只有一条路（store → actions → IPC），别再开第二条。
   token 在 `userData/remote.json`：没有它就生成；手机端所有 `/api/*` 都要它。 */
const remoteSrv = require('./remote-server.js');
let remote = null;
let remoteTheme = '';            /* 桌面当前主题（渲染进程上报）—— 手机跟着用同一套 */
const remotePending = new Map();
const undoPending = new Map();
const applyPending = new Map();

ipcMain.on('remote:theme', (e, id) => { remoteTheme = String(id || ''); });

function REMOTE_FILE() { return path.join(app.getPath('userData'), 'remote.json'); }

/* ── 手机对账快照（第三百六十八轮）──
   手机打开「对账」时会 POST 一份 {at, rows, base}：rows = 手机那边改了哪些，
   base = 基线里有哪些条目（key + 名字 + 种类 + 正文指纹）。
   这里只落一份 JSON —— 电脑那份的差异由渲染进程现算（它自己的 store 才是权威）。 */
const MAP_FIELD_FILE = () => path.join(app.getPath('userData'), 'sim-field.bin');

function PHONE_STATE_FILE() { return path.join(app.getPath('userData'), 'phone-state.json'); }

function remotePhoneState(body) {
  try {
    const json = JSON.stringify(body || {});
    if (json.length > 4 * 1024 * 1024) return { ok: false, error: '快照太大（>4MB）' };
    fs.writeFileSync(PHONE_STATE_FILE(), json);
    return { ok: true, at: Number((body && body.at) || 0) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

ipcMain.handle('phone-recon:get', () => {
  try { return JSON.parse(fs.readFileSync(PHONE_STATE_FILE(), 'utf8')); } catch (e) { return null; }
});

function remoteConfig() {
  try { return JSON.parse(fs.readFileSync(REMOTE_FILE(), 'utf8')) || {}; } catch (e) { return {}; }
}

function remoteToken() {
  const cfg = remoteConfig();
  if (typeof cfg.token === 'string' && cfg.token.length >= 8) return cfg.token;
  const token = remoteSrv.newToken();
  try {
    fs.mkdirSync(path.dirname(REMOTE_FILE()), { recursive: true });
    fs.writeFileSync(REMOTE_FILE(), JSON.stringify({ token, port: Number(cfg.port) || 8787 }, null, 2), 'utf8');
  } catch (e) { /* 存不下就这次会话有效 */ }
  return token;
}

/** 手机要的只有「哪个世界有哪些条目 + 正文」。直接从派生索引拿 —— 它已经是解析好的。 */
function remoteState() {
  const idx = ensureIndex(false);
  const worlds = {};
  for (const e of Object.values(idx.entries)) {
    const w = worlds[e.world] || (worlds[e.world] = { name: e.world, entries: [] });
    /* 第一百八十二轮：带上 path —— 手机要按文件夹分层，平铺没法用 */
    w.entries.push({ id: e.id, name: e.name, kind: e.kind, type: e.type, timeline: e.timeline, year: e.year, text: e.text, path: e.path });
  }
  /* 地图元数据（第三百一十五轮）：手机上的 AI 要能读"这个世界有哪些地图、上面有什么"。
     只给元数据（名字/尺寸/标记坐标/区域名/路径点数），**不给 SVG path 和整条轨迹** ——
     那些又长又用不上，白占手机的存储。 */
  const data = readDataJson();
  const mapsOf = (w) => {
    const ws = data && data.worldsets ? data.worldsets[w] : null;
    /* 轮廓点归一化到 0~1 并抽稀到 ≤80 个点：手机是画个形状，不需要原始精度 */
    const W = (m) => m.width || 1;
    const H = (m) => m.height || 1;
    const norm = (pts, max) => {
      const arr = pts || [];
      const step = arr.length > max ? arr.length / max : 1;
      const out = [];
      for (let i = 0; i < arr.length; i += step) {
        const pt = arr[Math.floor(i)];
        if (!pt) continue;
        out.push([Number((pt[0] / W(m)).toFixed(4)), Number((pt[1] / H(m)).toFixed(4))]);
      }
      return out;
    };
    return ((ws && ws.maps) || []).map((m) => ({
      id: m.id,
      name: m.name,
      width: m.width,
      height: m.height,
      markers: (m.markers || []).map((k) => ({ label: k.label, x: k.x, y: k.y, entityId: k.entityId })),
      regions: (m.regions || []).map((r) => {
        /* 中心点（归一化 0~1）：AI 看不见底图，只能靠"某区域中心 + 偏移"来落点 */
        let cx, cy;
        const pts = r.points || [];
        if (pts.length) {
          let sx = 0;
          let sy = 0;
          for (const pt of pts) { sx += pt[0]; sy += pt[1]; }
          cx = Number(((sx / pts.length) / (m.width || 1)).toFixed(3));
          cy = Number(((sy / pts.length) / (m.height || 1)).toFixed(3));
        }
        return { name: r.name, fill: r.fill, cx, cy, points: norm(r.points, 80) };
      }),
      paths: (m.paths || []).map((pp) => ({ points: (pp.points || []).length })),
      lines: (m.lines || []).map((ln) => ({ kind: ln.kind, points: norm(ln.points, 80) })),
      terrain: m.terrain ? { style: m.terrain.style, form: m.terrain.form, seed: m.terrain.seed } : undefined,
    }));
  };
  for (const w of Object.values(worlds)) w.maps = mapsOf(w.name);
  return { ok: true, generatedAt: Date.now(), theme: remoteTheme, worlds: Object.values(worlds) };
}

/** 把手机那一问交给渲染进程，等它把过程与回复 emit 回来（10 分钟兜底，别让手机转圈转到天荒地老） */
function remoteSay(text, emit, session) {
  const win = mainWin;
  if (!win || win.isDestroyed()) {
    emit('error', { message: '桌面窗口没开着 —— 手机上只能等人回来' });
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      remotePending.delete(id);
      emit('error', { message: '桌面这一轮超过 10 分钟了，先停下' });
      resolve();
    }, 10 * 60 * 1000);
    remotePending.set(id, { emit, timer, resolve });
    win.webContents.send('remote:say', { id, text, session });
  });
}

/** 手机把「它那边改过的条目」推过来（第三百一十四轮）。
 *  ⚠️ 这里**不碰文件**：只转给渲染进程，由它走 store/actions 落库（写盘仍然只有那一条路）。 */
function remoteApply(payload) {
  const win = mainWin;
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, error: '桌面窗口没开着' });
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      applyPending.delete(id);
      resolve({ ok: false, error: '桌面没响应（30 秒）' });
    }, 30 * 1000);
    applyPending.set(id, { resolve, timer });
    win.webContents.send('remote:apply', {
      id,
      items: payload && payload.items ? payload.items : [],
      maps: payload && payload.maps ? payload.maps : [],
    });
  });
}

ipcMain.on('remote:event', (e, msg) => {
  /* 撤回的回执走另一张表（它挂在 /api/undo 那次请求上，不挂在某一问上） */
  const u = msg && undoPending.get(msg.id);
  if (u && (msg.event === 'undone' || msg.event === 'undo-fail')) {
    clearTimeout(u.timer);
    undoPending.delete(msg.id);
    u.resolve(msg.event === 'undone' ? { ok: true } : { ok: false, error: (msg.data || {}).message || '撤回失败' });
    return;
  }
  /* 手机推过来的条目：一条回执（第三百一十四轮） */
  const a = msg && applyPending.get(msg.id);
  if (a && (msg.event === 'applied' || msg.event === 'apply-fail')) {
    clearTimeout(a.timer);
    applyPending.delete(msg.id);
    a.resolve(msg.event === 'applied'
      ? Object.assign({ ok: true }, msg.data || {})
      : { ok: false, error: (msg.data || {}).message || '推不过去' });
    return;
  }
  const p = msg && remotePending.get(msg.id);
  if (!p) return;   /* 已经超时/关掉了：迟到的事件直接丢 */
  if (msg.event === 'sessions') {
    clearTimeout(p.timer);
    remotePending.delete(msg.id);
    p.resolve(msg.data || { ok: false });
    return;
  }
  if (msg.event === 'done') {
    clearTimeout(p.timer);
    remotePending.delete(msg.id);
    p.resolve();
    return;
  }
  p.emit(msg.event, msg.data || {});
});


/* ══ 手机只读接口（第一百七十七轮）════════════════════════════════
   地图 / 结构体 / 回收站 / 备份 / 词库 —— 全是**读**，一律不写盘。
   地图只给区域/标记/开放线（地形是程序化现算的，手机不复算），手机上照 Path2D 画一遍。 */
function readDataJson() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE(), 'utf8')); } catch (e) { return null; }
}

let remoteLibCache = null;

function remoteExtra(kind, arg) {
  if (kind === 'maps') {
    const ws = readDataJson()?.worldsets?.[arg];
    return { ok: true, maps: (ws && ws.maps) || [] };
  }
  if (kind === 'schema') {
    const ws = readDataJson()?.worldsets?.[arg];
    return { ok: true, types: (ws && ws.entityTypes) || {} };
  }
  if (kind === 'trash') {
    const dir = path.join(VAULT_DIR(), '.trash');
    const items = [];
    try {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (f.name.startsWith('.')) continue;
        const st = fs.statSync(path.join(dir, f.name));
        items.push({ name: f.name, dir: f.isDirectory(), at: st.mtimeMs, bytes: st.size });
      }
    } catch (e) { /* 没有回收站 = 空的 */ }
    items.sort((a, b) => b.at - a.at);
    return { ok: true, items: items.slice(0, 200) };
  }
  if (kind === 'backups') {
    const r = listBackups('data');
    return { ok: !!(r && r.ok), items: ((r && r.entries) || []).map((x) => ({ name: x.name, label: x.label, kind: x.kind, at: x.mtime, bytes: x.bytes, restorable: x.restorable })) };
  }
  if (kind === 'lib') {
    if (!remoteLibCache) {
      try { remoteLibCache = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'character_lib.json'), 'utf8')); }
      catch (e) { remoteLibCache = {}; }
    }
    return { ok: true, lib: remoteLibCache };
  }
  return { ok: false, error: '没有这个接口' };
}

/** 手机点「撤回这一轮」：交给渲染进程按 diff 反向操作，5 分钟兜底 */
function remoteUndo(id) {
  const win = mainWin;
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, error: '桌面窗口没开着' });
  if (!id) return Promise.resolve({ ok: false, error: '没带 id' });
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      undoPending.delete(id);
      resolve({ ok: false, error: '桌面没响应' });
    }, 5 * 60 * 1000);
    undoPending.set(id, { resolve, timer });
    win.webContents.send('remote:undo', { id });
  });
}

/** 会话管理（列表 / 新建 / 改名）：渲染进程拥有会话，这里只转发 */
function remoteSessions(op) {
  const win = mainWin;
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, error: '桌面窗口没开着' });
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      remotePending.delete(id);
      resolve({ ok: false, error: '桌面没响应' });
    }, 10000);
    remotePending.set(id, { emit: () => {}, timer, resolve });
    win.webContents.send('remote:sessions', { id, op });
  });
}

/* 对外那一层已经挪到独立进程（remote-service.js）：桌面应用只监听回环，
   手机连的是 node 那个进程 —— Windows 防火墙里放行的是 node.exe，不是 electron.exe。 */
const APP_REMOTE_PORT = Number(process.env.LK_APP_PORT || 8788);   /* 测试实例可以用环境变量错开端口 */
const PUBLIC_REMOTE_PORT = 8789;

function startRemote() {
  if (remote) return remote;
  const cfg = remoteConfig();
  const port = APP_REMOTE_PORT;
  const token = remoteToken();
  remote = { token, port: PUBLIC_REMOTE_PORT, urls: remoteSrv.lanUrls(PUBLIC_REMOTE_PORT) };
  remoteSrv.createRemoteServer({
    root: path.join(__dirname, 'app-dist'),
    token,
    port,
    bind: '127.0.0.1',
    getState: remoteState,
    getGraph: (world) => ({ ok: true, graph: indexBuild.graphOf(ensureIndex(false), world) }),
    getExtra: remoteExtra,
    onUndo: remoteUndo,
    onSessions: remoteSessions,
    onSay: remoteSay,
    onApply: remoteApply,
    onPhoneState: remotePhoneState,
    mapFieldPath: MAP_FIELD_FILE,
  });
  return remote;
}

/** 跑一段 AI 写的纯函数脚本（沙箱线程 + 超时；见 tools/sim-worker.cjs）。
 *  ⚠️ 只给"算一张网格"用：没有文件、没有网络、没有 require。 */
function runSimJob(job) {
  return new Promise((resolve) => {
    if (!WorkerCtor) { resolve({ ok: false, error: '这个运行环境没有 worker_threads' }); return; }
    const timeoutMs = Math.max(500, Math.min(30000, Number(job && job.timeoutMs) || 8000));
    let done = false;
    let worker = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (worker) worker.terminate(); } catch (e) { /* 已经退了 */ }
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: `算太久了（超过 ${Math.round(timeoutMs / 1000)} 秒），先停下` }), timeoutMs + 500);
    try {
      worker = new WorkerCtor(path.join(__dirname, 'tools', 'sim-worker.cjs'), {
        workerData: { code: String((job && job.code) || ''), input: (job && job.input) || {}, timeoutMs },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      });
    } catch (e) {
      finish({ ok: false, error: '起不了计算线程：' + (e && e.message ? e.message : String(e)) });
      return;
    }
    worker.on('message', (msg) => finish(msg && typeof msg === 'object' ? msg : { ok: false, error: '线程没回东西' }));
    worker.on('error', (e) => finish({ ok: false, error: (e && e.message ? e.message : String(e)) }));
    worker.on('exit', (code) => { if (!done) finish({ ok: false, error: '计算线程退了（' + code + '）' }); });
  });
}

ipcMain.handle('sim:run', (e, job) => runSimJob(job));

ipcMain.handle('remote:info', () => {
  try {
    const r = startRemote();
    return { ok: true, port: r.port, token: r.token, urls: r.urls };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* ── IPC: 读取单个节点原始 .md 文本（检测 #正文： 标签是否缺失用）── */
ipcMain.handle('vault:readNode', (e, { wsName, tlName, nodeId }) => {
  try {
    const wsDir = WORLD_ROOT(String(wsName || ''));
    if (!fs.existsSync(wsDir)) return { ok: false, error: '世界不存在' };
    for (const tl of fs.readdirSync(wsDir, { withFileTypes: true })) {
      if (!tl.isDirectory()) continue;
      const tlDir = path.join(wsDir, tl.name);
      const scanDir = (dir) => {
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.md')) continue;
          const text = fs.readFileSync(path.join(dir, f), 'utf8');
          const n = mdToNode(text);
          if (n && n.id === nodeId) return text;
        }
        return null;
      };
      /* 类型文件夹层 + 时间线直接 .md 都找 */
      for (const sub of fs.readdirSync(tlDir, { withFileTypes: true })) {
        const p = path.join(tlDir, sub.name);
        if (sub.isDirectory()) { const found = scanDir(p); if (found) return { ok: true, text: found }; }
        else if (sub.name.endsWith('.md')) { const found = scanDir(tlDir); if (found) return { ok: true, text: found }; }
      }
    }
    return { ok: false, error: '节点未找到' };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: 写入单个节点 .md（frontmatter + 正文）── */
ipcMain.handle('vault:write', (e, { wsName, tlName, node }) => {
  try {
    writeVaultNodeSync(wsName, tlName, node);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: 写入单个实体 .md（<世界>/_设定/<类型>/<名字>.md）── */
ipcMain.handle('vault:write-entity', (e, { wsName, typeName, entity }) => {
  try {
    writeVaultEntitySync(wsName, typeName, entity);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/** 删除实体：把它的 .md 移进回收站（按 id 在 `<世界>/_设定/**` 里找，而不是按名字 ——
 *  用户可能刚改过名字，文件名已经变了）。不移走文件的话，下次重扫会把它从文件里拉回来
 *  （与节点删除同一个坑，见上面 vault:delete 的说明）。 */
ipcMain.handle('vault:delete-entity', (e, { wsName, entity }) => {
  try {
    const root = VAULT_DIR();
    /* 导入来的笔记：删它自己那份文件（进回收站，可恢复），别去 `_设定` 里瞎找 */
    if (entity && entity.importPath) {
      const moved = moveToTrash(entity.importPath, {
        kind: 'entity', title: entity.name || path.basename(entity.importPath),
        world: wsName, type: entity.typeId, entityId: entity.id,
      });
      return { ok: true, moved: moved ? 1 : 0 };
    }
    const entRoot = path.join(WORLD_ROOT(wsName), ENTITY_DIR);
    if (!fs.existsSync(entRoot)) return { ok: true, moved: 0 };
    let moved = 0;
    for (const t of fs.readdirSync(entRoot, { withFileTypes: true })) {
      if (!t.isDirectory() || t.name.startsWith('.')) continue;
      const tDir = path.join(entRoot, t.name);
      for (const f of fs.readdirSync(tDir)) {
        if (!f.endsWith('.md')) continue;
        const p = path.join(tDir, f);
        let old = null;
        try { old = mdToEntity(fs.readFileSync(p, 'utf8')); } catch (err) { continue; }
        if (!old || old.id !== entity.id) continue;
        moveToTrash(path.relative(root, p), { kind: 'entity', title: old.name || f, world: wsName, type: t.name, entityId: entity.id });
        moved++;
      }
    }
    return { ok: true, moved };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ══ 回收站（vault/.trash）══════════════════════════════════════════════
   为什么需要：删除不可逆，而 .md 是「文件为源」——只从 store 删不清文件，下次扫描节点就复活。
   所以「删除」= 把 vault 内的文件/目录**移进** .trash（同盘 rename，瞬时且可恢复）。

   结构：.trash/ 下**平铺**存放实体文件，另有一份 index.json 记录每一项的原始相对路径。
   为什么要有索引：文件名带时间戳前缀只能避免重名，还原不出「哪个世界/哪条时间线/哪个类型文件夹」，
   而恢复要的正是那一条路径。
   index.json 里没有的项 = 「孤儿」（早期版本删除留下的平铺文件），恢复时定位不了原位，
   由用户在回收站里指定目标世界/时间线，按 md 内容里的 kind/title 拼回路径。 */
const TRASH_DIR = () => path.join(VAULT_DIR(), '.trash');
const TRASH_INDEX = () => path.join(TRASH_DIR(), 'index.json');

function readTrashIndex() {
  try {
    const a = JSON.parse(fs.readFileSync(TRASH_INDEX(), 'utf8'));
    return Array.isArray(a) ? a.filter((x) => x && x.trashName) : [];
  } catch (err) { return []; }   /* 索引缺失/损坏 → 全部按孤儿处理，不阻塞回收站 */
}
function writeTrashIndex(arr) {
  const d = TRASH_DIR();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(TRASH_INDEX(), JSON.stringify(arr, null, 2), 'utf8');
}
/** 回收站里已不存在的项 → 从索引摘掉（恢复/清空后自愈，不需要各自维护） */
function pruneTrashIndex() {
  const d = TRASH_DIR();
  writeTrashIndex(readTrashIndex().filter((x) => fs.existsSync(path.join(d, x.trashName))));
}

/** 把 vault 内的相对路径（文件或目录）移进 .trash 并登记。源不存在返回 null。 */
function moveToTrash(relPath, meta) {
  const src = path.join(VAULT_DIR(), relPath);
  if (!fs.existsSync(src)) return null;
  const d = TRASH_DIR();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  const ts = Date.now();
  const base = path.basename(relPath) || 'item';
  let n = 0;
  let name = `${ts}-${base}`;
  while (fs.existsSync(path.join(d, name))) { n++; name = `${ts}-${n}-${base}`; }
  fs.renameSync(src, path.join(d, name));
  const entry = {
    id: `${ts}-${n}-${Math.random().toString(36).slice(2, 8)}`,
    kind: (meta && meta.kind) || 'node',        /* node | timeline | world | entity */
    relPath,                                     /* vault 内原始相对路径 —— 恢复就靠它 */
    trashName: name,
    ts,
    title: (meta && meta.title) || base,
    world: (meta && meta.world) || undefined,
    timeline: (meta && meta.timeline) || undefined,
    nodeId: (meta && meta.nodeId) || undefined,
    /* 实体专用：type = 类型 id（恢复到 store 时要还原成 typeId），entityId = 被删实体的 id。
       以前这两项收了却没登记 —— 恢复时只能靠 .md frontmatter 里的 `type:` 兜底，
       而 frontmatter 的 type 来自文件夹名，用户改过类型后就对不上。 */
    type: (meta && meta.type) || undefined,
    entityId: (meta && meta.entityId) || undefined,
  };
  const idx = readTrashIndex();
  idx.push(entry);
  writeTrashIndex(idx);
  return entry;
}

/** 目录项占用（文件取字节，目录递归累加）：回收站列表显示用 */
function pathSize(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    let sum = 0;
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) sum += pathSize(path.join(p, ent.name));
    return sum;
  } catch (err) { return 0; }
}

/* ── IPC: 删除节点的 .md（移到 vault/.trash/，回收站可恢复）──
   为什么必须动文件：.md 是「文件为源」，store 里删掉节点但文件还在的话，
   下次启动 vault 扫描会把它读回来 —— 节点复活。
   按 id 在时间线目录下递归找，而不是用 nodePath 直接算：
   title 改过或 kind 换过文件夹时，算出来的路径已经不是文件实际所在位置。 */
ipcMain.handle('vault:delete', (e, { wsName, tlName, node }) => {
  try {
    if (!node || !node.id) return { ok: false, error: 'missing node id' };
    /* 索引里的节点：删那一行（没有文件可移）——先给整份索引文件留一个回收站快照 */
    if (node.indexFile) {
      const removed = deleteIndexNodeSync(node);
      return { ok: true, moved: removed };
    }
    const tlDir = path.join(WORLD_ROOT(wsName), safeName(tlName));
    const found = [];
    const collect = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) { collect(p); continue; }
        if (!ent.name.endsWith('.md')) continue;
        try {
          const n = mdToNode(fs.readFileSync(p, 'utf8'));
          if (n && n.id === node.id) found.push(p);
        } catch (err) { /* 读不了的跳过 */ }
      }
    };
    collect(tlDir);
    if (!found.length) return { ok: true, moved: 0 };   /* 从没落过盘，也算删成功 */
    let moved = 0;
    for (const p of found) {
      const ent = moveToTrash(path.relative(VAULT_DIR(), p), {
        kind: 'node', title: node.title || path.basename(p),
        world: wsName, timeline: tlName, nodeId: node.id,
      });
      if (ent) moved++;
    }
    return { ok: true, moved };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: 删除整条时间线 / 整个世界观（目录整体移进回收站，可恢复）── */
ipcMain.handle('vault:delete-timeline', (e, { wsName, tlName }) => {
  try {
    const ent = moveToTrash(path.join(REL_WORLD(wsName), safeName(tlName)), {
      kind: 'timeline', title: tlName, world: wsName, timeline: tlName,
    });
    return { ok: true, moved: ent ? 1 : 0, entry: ent };
  } catch (err) { return { ok: false, error: String(err) }; }
});
ipcMain.handle('vault:delete-world', (e, { wsName }) => {  try {
    const ent = moveToTrash(REL_WORLD(wsName), { kind: 'world', title: wsName, world: wsName });
    return { ok: true, moved: ent ? 1 : 0, entry: ent };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* 建一个世界观目录（`<vault>/<世界名>/`，名字走 `safeName()` —— 与 delete-world 同一套规则，
   所以「建出来的目录」一定能被后面的「删/回收站」按同一个名字找回来）。
   ⭐ 为什么删世界有 `vault:delete-world`、建世界就必须有这一条：
   `src/main.ts` 的 `vaultToWorldData()` 是**按扫描结果遍历世界**的（`for (const [wsName, tls] of Object.entries(worlds))`），
   一个在 vault 里没有目录的世界，下一次 `vault-changed` 回扫（任何 .md 外部改动、甚至助手自己的一次删除写盘）
   就会从 store 里消失，紧接着被自动落盘永久写没 —— 实测：助手 `create_world` 建出来的世界活不过一轮。
   （**空的时间线**不用管：`vaultToWorldData()` 里有专门一条"base 里 0 节点的时间线保留"的例外。） */
ipcMain.handle('vault:ensure-world', (e, payload) => {
  const name = String((payload && payload.name) || '').trim();
  if (!name) return { ok: false, error: '要建哪个世界的目录？（name）' };
  try {
    const dir = WORLD_ROOT(name);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return { ok: true, path: dir };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* 库的读法：`<vault>/.lingkuang/vault.json` 的 `worldsBase`（第一百五十二轮）。
   渲染层那条「这个库像是按 `设定/` 分世界的，要不要按这个读法打开」的提示条点「按这个打开」时调它。
   ⚠️ 只写一个读法文件，**不碰任何笔记**；写错路径会被 vault-config 归一作废成默认读法。 */
ipcMain.handle('vault:set-worlds-base', (e, { base } = {}) => {
  try {
    const p = vaultCfg.writeConfig(VAULT_DIR(), { worldsBase: base });
    return { ok: true, path: p, worldsBase: vaultCfg.readConfig(VAULT_DIR()).worldsBase };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* 改世界观 / 时间线名字 = 改**目录名**（vault 里 `<世界>/<时间线>/…`）。
   为什么必须在这一层做：只改 store 里的名字，下次写盘会把 .md 写进新目录，而旧目录连同旧文件
   留在原地 —— 回扫时它们是**另一个世界 / 另一条时间线**，于是重命名之后页签多一个、内容还重复。
   所以先把目录挪过去、再改名字（见 `src/store/actions.ts` 的 renameWorld / renameTimeline）。 */
ipcMain.handle('vault:rename-world', (e, { from, to } = {}) => {
  try {
    const a = safeName(String(from || '').trim());
    const b = safeName(String(to || '').trim());
    if (!a || !b) return { ok: false, error: '名字不能为空' };
    if (a === b) return { ok: true, moved: 0 };
    const root = WORLDS_DIR();
    const src = path.join(root, a);
    const dst = path.join(root, b);
    if (!fs.existsSync(src)) { if (!fs.existsSync(dst)) return { ok: false, error: '源目录不存在' }; return { ok: true, moved: 0 }; }
    if (fs.existsSync(dst)) return { ok: false, error: `目标已存在：${b}` };
    fs.renameSync(src, dst);
    return { ok: true, moved: 1 };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('vault:rename-timeline', (e, { wsName, from, to } = {}) => {
  try {
    const ws = safeName(String(wsName || '').trim());
    const a = safeName(String(from || '').trim());
    const b = safeName(String(to || '').trim());
    if (!ws || !a || !b) return { ok: false, error: '名字不能为空' };
    if (a === b) return { ok: true, moved: 0 };
    const src = path.join(WORLD_ROOT(ws), a);
    const dst = path.join(WORLD_ROOT(ws), b);
    if (!fs.existsSync(src)) { if (!fs.existsSync(dst)) return { ok: false, error: '源目录不存在' }; return { ok: true, moved: 0 }; }
    if (fs.existsSync(dst)) return { ok: false, error: `目标已存在：${b}` };
    fs.renameSync(src, dst);
    return { ok: true, moved: 1 };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* 「帮助」面板要的两个入口：打开使用手册（只认 https，避免被数据里的字符串带去开本地文件）、
   打开数据目录（用户手册里写的那条 `%APPDATA%\lingkuang\`）。 */
ipcMain.handle('app:open-external', (e, { url } = {}) => {
  try {
    const u = String(url || '');
    if (!/^https:\/\//i.test(u)) return { ok: false, error: '只允许 https 链接' };
    void shell.openExternal(u);
    return { ok: true };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('app:open-data-dir', () => {
  try {
    const dir = app.getPath('userData');
    void shell.openPath(dir);
    return { ok: true, path: dir };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* ══ 导入散文件（第一百五十八轮）══════════════════════════════════════════
   用户的入口是「桌面上几个 txt」，不是"已经整理好的库"。三步都在 `md-import.js`（纯函数）：
   挑文件 → 出候选读法 → 落盘。这里只管 IO、编码、以及"别覆盖已有文件"。

   编码：先跳过 BOM，再按 UTF-8 **严格**解；解不动才退 gb18030（中文 Windows 的老 txt）。
   实测用户那 8 份原稿都是 UTF-8，但别人的不一定是 —— 退路必须有。 */
function decodeText(buf) {
  const b = buf;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf8');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch (err) {
    try { return new TextDecoder('gb18030').decode(b); }
    catch (err2) { return b.toString('utf8'); }
  }
}

ipcMain.handle('import:pick', async (e, { dir } = {}) => {
  try {
    let folder = String(dir || process.env.LINGKUANG_TEST_IMPORT_DIR || '');
    if (!folder) {
      const r = await dialog.showOpenDialog(mainWin, {
        title: '选一个放着 txt / md 的文件夹',
        properties: ['openDirectory'],
      });
      if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
      folder = r.filePaths[0];
    }
    if (!fs.existsSync(folder)) return { ok: false, error: `文件夹不存在：${folder}` };
    const files = [];
    for (const ent of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!ent.isFile() || ent.name.startsWith('.')) continue;
      if (!/\.(txt|md|markdown)$/i.test(ent.name)) continue;
      files.push({ name: ent.name, text: decodeText(fs.readFileSync(path.join(folder, ent.name))) });
    }
    if (!files.length) return { ok: false, error: '这个文件夹里没有 .txt / .md' };
    return { ok: true, dir: folder, files };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/** 计划里**不带正文**：110 条的正文会把 IPC 撑到几十 MB，而且界面只用得到标题/字段/字数。
 *  真正落盘时用 profile 复算一遍（`applyProfile`），结果与预览一致。 */
function slimPlan(plan) {
  return {
    counts: plan.counts,
    worlds: plan.worlds.map((w) => ({
      name: w.name,
      entries: w.entries.map((e) => ({ title: e.title, fieldCount: e.fields.length, bodyLen: e.bodyLen })),
      timeline: w.timeline.map((t) => ({ year: t.year, title: t.title })),
      story: w.story.map((s) => ({ title: s.title })),
    })),
  };
}

ipcMain.handle('import:plan', (e, { files } = {}) => {
  try {
    const r = mdImport.proposeImport(files || []);
    /* 上次用的是哪套读法：面板据此**默认选中同一个候选**（用户 2026-11-28：「记住上一次」） */
    const saved = vaultCfg.readImportProfile(VAULT_DIR());
    return {
      ok: true,
      description: r.description,
      savedCandidate: saved && saved.candidateId ? saved.candidateId : null,
      candidates: r.candidates.map((c) => ({
        id: c.id,
        label: c.label,
        counts: c.plan.counts,
        plan: slimPlan(c.plan),
        profile: c.profile,
      })),
    };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('import:apply', (e, { files, profile, skip } = {}) => {
  try {
    const list = files || [];
    const plan = mdImport.applyProfile(list, profile || { version: 1 });
    /* `skip` = 用户在预览里取消勾选的 `世界|标题` */
    const skipSet = new Set(skip || []);
    const filtered = {
      ...plan,
      worlds: plan.worlds.map((w) => ({
        ...w,
        entries: w.entries.filter((x) => !skipSet.has(`${w.name}|${x.title}`)),
      })),
    };
    const originals = list.map((f) => ({
      world: mdImport.classifyFile(f.name, f.text).worldName || f.name.replace(/\.[^.]+$/, ''),
      name: f.name,
      text: f.text,
    }));
    const outs = mdImport.materialize(filtered, { originals });
    const base = WORLDS_DIR();
    let wrote = 0;
    let skipped = 0;
    for (const o of outs) {
      const p = path.join(base, ...o.relPath.split('/'));
      if (fs.existsSync(p)) { skipped++; continue; }        /* 已经有同名文件：不覆盖 */
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, o.content, 'utf8');
      wrote++;
    }
    /* 记住这次的读法（第二次导入同一批文件不再问） */
    try { vaultCfg.writeImportProfile(VAULT_DIR(), profile || { version: 1 }); } catch (err) { /* 记不住不挡导入 */ }
    return { ok: true, wrote, skipped, total: outs.length, counts: filtered.counts };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('import:profile', () => {
  try { return { ok: true, profile: vaultCfg.readImportProfile(VAULT_DIR()) }; }
  catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  dataDir: app.getPath('userData'),
  vault: VAULT_DIR(),
  /* ⭐ 第一百五十二轮：库的读法 + 探测到的候选（渲染层据此提示"要不要按这个读法导入"） */
  worldsBase: vaultCfg.readConfig(VAULT_DIR()).worldsBase,
  /* ⭐ 第一百六十轮：`vault.json` **存在**就说明读法已经定过了，哪怕它是空串（= 顶层 = 世界）。
     渲染层原来只看 `worldsBase` 是不是真值 —— 用户选了「保持现状」写进文件之后，空串是假值，
     每次启动都再问一遍；而这个提示的两个按钮里，「按 xxx/ 打开」会把现有世界读成另一个形状
     （真机就这么把库读坏过一次：世界没了、标尺和页签一起消失）。 */
  hasReadConfig: fs.existsSync(vaultCfg.configPath(VAULT_DIR())),
  worldCandidates: vaultCfg.detectCandidates(VAULT_DIR()),
}));

/* ── 地图底图缓存（⭐ 第一百三十三轮）─────────────────────────────────────────
   用户 2026-10-31：「为什么每次进入灵框时都要重新渲染一次地图」。
   地形是**参数的纯函数**（`MapData.terrain` 里只有种子/档位/数量，图每次现算 —— 这是有意的：
   图不进 worldbuilding.json，数据文件才不会被几张位图撑大）。代价是每次启动都要重算一遍：
   星球 ~1.9s（场 1.4 + 上色 0.5）、局部 ~130ms，还要盖一层遮罩。
   这里把**渲染好的那一帧**（连同状态行那份统计）留在 `userData/mapcache/`：参数（含版本号）
   没变就直接贴图 —— 不建网格、不算场、不挂遮罩，也不依赖 WebGL。
   ⚠️ 键由渲染层算（`src/ui/map-cache.ts`）；主进程只按 key 的 sha1 存一个文件 + 一份 index.json。
   ⚠️ 改了**生成算法**却没抬 `MAP_CACHE_VERSION` ⇒ 用户会一直看到旧地形；配色表有
      `styleFingerprint()` 自动兜（`src/mapgen/styles.ts`）。这条写在渲染层那个文件的头注释里。
   ⚠️ 条数上限 8（一张 1536² 的 WebP 约 0.3~1MB）：换档位/换世界来回用不会把盘撑爆。
   ⚠️ 它**不是备份资产**：删掉 `mapcache/` 只会让下次启动重算一遍，不影响任何数据。 */
const MAP_CACHE_DIR = () => path.join(app.getPath('userData'), 'mapcache');
const MAP_CACHE_MAX = 8;
const MAP_CACHE_INDEX = () => path.join(MAP_CACHE_DIR(), 'index.json');

function readMapCacheIndex() {
  try {
    const a = JSON.parse(fs.readFileSync(MAP_CACHE_INDEX(), 'utf8'));
    /* 文件名一律是我们自己生成的 `sha1(key).webp/png`：手改坏的索引不该被当成路径去读
       （`entry.file` 会进 `path.join`，允许 `..` 等于给渲染层开了一个读任意文件的口子） */
    return Array.isArray(a)
      ? a.filter((e) => e && typeof e.key === 'string' && typeof e.file === 'string'
        && /^[a-f0-9]{20}\.(webp|png)$/.test(e.file))
      : [];
  } catch { return []; }
}

function writeMapCacheIndex(list) {
  try {
    const dir = MAP_CACHE_DIR();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    /* 先写临时文件再 rename：写到一半崩掉也不会留下半截 index（读不出来的索引 = 缓存全丢） */
    const tmp = MAP_CACHE_INDEX() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list));
    fs.renameSync(tmp, MAP_CACHE_INDEX());
  } catch (e) { /* 缓存写不下不算错：下次照样重算 */ }
}

ipcMain.handle('map:cache-index', () => {
  try {
    const all = readMapCacheIndex();
    const dir = MAP_CACHE_DIR();
    /* 文件被删/被搬走后索引里会留空条目 —— 读的时候顺手清掉（不报错，只是不再命中） */
    const alive = all.filter((e) => { try { return fs.existsSync(path.join(dir, e.file)); } catch { return false; } });
    if (alive.length !== all.length) writeMapCacheIndex(alive);
    return { ok: true, entries: alive.map((e) => ({ key: e.key, stats: e.stats ?? null, ts: e.ts ?? 0 })) };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('map:cache-get', (e, key) => {
  try {
    const k = String(key || '');
    if (!k) return { ok: false };
    const entry = readMapCacheIndex().find((x) => x.key === k);
    if (!entry) return { ok: false };
    const buf = fs.readFileSync(path.join(MAP_CACHE_DIR(), entry.file));
    const mime = entry.file.endsWith('.png') ? 'image/png' : 'image/webp';
    return { ok: true, url: `data:${mime};base64,${buf.toString('base64')}`, stats: entry.stats ?? null };
  } catch (err) { return { ok: false, error: String(err) }; }
});

ipcMain.handle('map:cache-put', (e, payload) => {
  try {
    const p = payload || {};
    const k = String(p.key || '');
    const m = /^data:image\/(webp|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(p.url || ''));
    if (!k || !m) return { ok: false, error: '坏参数' };
    const buf = Buffer.from(m[2], 'base64');
    /* 上限 8MB：真出问题（比如误传了整张 3072² 的 PNG）宁可这次不缓存，也别把盘写满 */
    if (buf.length > 8 * 1024 * 1024) return { ok: false, error: 'too-large' };
    const dir = MAP_CACHE_DIR();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const file = crypto.createHash('sha1').update(k).digest('hex').slice(0, 20) + (m[1] === 'png' ? '.png' : '.webp');
    fs.writeFileSync(path.join(dir, file), buf);
    const all = readMapCacheIndex();
    const prev = all.find((x) => x.key === k);
    const list = all.filter((x) => x.key !== k);
    list.unshift({ key: k, file, ts: Date.now(), stats: p.stats || null });
    /* 同一条键换了扩展名（webp ⇄ png）时，旧文件要一起删，否则会留成孤儿文件 */
    if (prev && prev.file !== file) {
      try { fs.unlinkSync(path.join(dir, prev.file)); } catch { /* 已经不在就算了 */ }
    }
    while (list.length > MAP_CACHE_MAX) {
      const old = list.pop();
      try { if (old && old.file !== file) fs.unlinkSync(path.join(dir, old.file)); } catch { /* 已经不在就算了 */ }
    }
    writeMapCacheIndex(list);
    return { ok: true, file };
  } catch (err) { return { ok: false, error: String(err) }; }
});

/* ── IPC: 回收站列表 = 索引登记项 + 孤儿项 ── */
ipcMain.handle('vault:trash-list', () => {
  try {
    const d = TRASH_DIR();
    if (!fs.existsSync(d)) return { ok: true, entries: [], orphans: [] };
    const idx = readTrashIndex();
    const known = new Set(idx.map((x) => x.trashName));
    known.add('index.json');
    const entries = idx.map((x) => {
      const p = path.join(d, x.trashName);
      const exists = fs.existsSync(p);
      let preview = '';
      try {
        if (exists && fs.statSync(p).isFile()) {
          if (x.kind === 'entity') {
            const e = mdToEntity(fs.readFileSync(p, 'utf8'));
            preview = `${e.name || ''}${e.type ? ' · ' + e.type : ''}`;
          } else {
            const n = mdToNode(fs.readFileSync(p, 'utf8'));
            if (n) preview = `${n.title || ''}${n.year !== undefined ? ' · ' + n.year : ''}`;
          }
        }
      } catch (err) { /* 预览失败不影响列表 */ }
      return { ...x, exists, size: exists ? pathSize(p) : 0, preview };
    });
    const orphans = fs.readdirSync(d, { withFileTypes: true })
      .filter((ent) => !known.has(ent.name))
      .map((ent) => ({
        id: 'orphan:' + ent.name, kind: 'orphan', trashName: ent.name, title: ent.name,
        ts: 0, exists: true, size: pathSize(path.join(d, ent.name)), preview: '',
      }))
      .sort((a, b) => a.trashName.localeCompare(b.trashName));
    entries.sort((a, b) => b.ts - a.ts);
    return { ok: true, entries, orphans };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: 从回收站恢复 ──
   items = [{ trashName, world?, timeline? }]（孤儿项必须带 world/timeline —— 它没有原路径）。
   恢复 = 移回 vault 原位；并把恢复出来的数据一并返回，渲染层据此直接插回 store，
   不必重启或整库重扫（节点级恢复即时可见）。 */
ipcMain.handle('vault:trash-restore', (e, payload) => {
  try {
    const d = TRASH_DIR();
    const items = (payload && payload.items) || [];
    const idx = readTrashIndex();
    const restored = [];
    const failed = [];
    for (const it of items) {
      const name = String(it.trashName || '');
      if (!name || name === 'index.json' || name.includes('..') || name.includes('/') || name.includes('\\')) {
        failed.push({ name, error: '非法项名' }); continue;
      }
      const src = path.join(d, name);
      if (!fs.existsSync(src)) { failed.push({ name, error: '回收站里已不存在该文件' }); continue; }
      const rec = idx.find((x) => x.trashName === name);
      let relPath = rec && rec.relPath ? rec.relPath : '';
      let nodeData = null;
      if (!relPath) {
        /* 孤儿：位置未知，用 md 内容里的 kind/title 拼回指定时间线下的正确类型文件夹。
           注意 nodeToMd 的 frontmatter **不写 kind**（kind 由「文件夹名」承载，vault:scan 才用
           sub.name 回填），所以孤儿文件里通常没有 kind —— 由调用方（回收站 UI）让用户选，
           否则会静默落到「事件/」把角色/地点错位。 */
        if (!it.world || !it.timeline) { failed.push({ name, error: '缺少原始位置，需指定恢复到哪个世界/时间线' }); continue; }
        try { if (fs.statSync(src).isFile()) nodeData = mdToNode(fs.readFileSync(src, 'utf8')); } catch (err) { nodeData = null; }
        if (!nodeData) { failed.push({ name, error: '无法解析为节点文件，请手工处理' }); continue; }
        relPath = path.join(safeName(it.world), safeName(it.timeline),
          safeName(it.nodeKind || nodeData.kind || '事件'), safeName(nodeData.title || nodeData.id) + '.md');
      }
      const dest = path.join(VAULT_DIR(), relPath);
      const destDir = path.dirname(dest);
      if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
      let finalDest = dest;
      if (fs.existsSync(finalDest)) {   /* 原位已有同名文件：不覆盖，加后缀并存 */
        const parsed = path.parse(dest);
        finalDest = path.join(parsed.dir, `${parsed.name}-恢复${Date.now() % 100000}${parsed.ext}`);
      }
      fs.renameSync(src, finalDest);
      const kind = (rec && rec.kind) || 'node';
      const out = { relPath: path.relative(VAULT_DIR(), finalDest), kind };
      if (kind === 'world') {
        out.world = path.basename(finalDest);
        out.timelines = scanWorldDir(finalDest);
      } else if (kind === 'timeline') {
        out.world = path.relative(VAULT_DIR(), path.dirname(finalDest));
        out.timeline = path.basename(finalDest);
        out.nodes = scanTimelineDir(finalDest);
      } else if (kind === 'entity') {
        /* 实体恢复：文件已按索引里的 relPath 移回 `_设定/<类型>/<名字>.md`，
           这里把解析出来的实体一并返回，渲染层据此直接插回 store（不必重扫）。 */
        let en = null;
        try { en = mdToEntity(fs.readFileSync(finalDest, 'utf8')); } catch (err) { en = null; }
        out.world = (rec && rec.world) || it.world;
        out.type = (rec && rec.type) || it.entityType;
        out.entity = en;
      } else {
        let n = nodeData;
        if (!n) { try { n = mdToNode(fs.readFileSync(finalDest, 'utf8')); } catch (err) { n = null; } }
        out.node = n;
        out.world = (rec && rec.world) || it.world;
        out.timeline = (rec && rec.timeline) || it.timeline;
      }
      restored.push(out);
    }
    pruneTrashIndex();
    return { ok: true, restored, failed };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: 彻底删除回收站项（不可恢复）。payload.all=true 清空 ── */
ipcMain.handle('vault:trash-purge', (e, payload) => {
  try {
    const d = TRASH_DIR();
    if (!fs.existsSync(d)) return { ok: true, purged: 0 };
    let purged = 0;
    if (payload && payload.all) {
      for (const ent of fs.readdirSync(d)) {
        if (ent === 'index.json') continue;
        fs.rmSync(path.join(d, ent), { recursive: true, force: true });
        purged++;
      }
      writeTrashIndex([]);
    } else {
      for (const n of (payload && payload.names) || []) {
        const s = String(n || '');
        if (!s || s === 'index.json' || s.includes('..') || s.includes('/') || s.includes('\\')) continue;
        fs.rmSync(path.join(d, s), { recursive: true, force: true });
        purged++;
      }
      pruneTrashIndex();
    }
    return { ok: true, purged };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});


/* ── IPC: 退出前同步落盘（渲染进程在 beforeunload 里 sendSync）──
   payload = { data?: WorldData, nodes?: [{wsName, tlName, node}] }
   同步通道，主进程写完才让渲染进程继续销毁。 */
ipcMain.on('app:flush-sync', (e, payload) => {
  const out = { ok: true, wrote: 0, failed: 0 };
  try {
    if (payload && payload.data) {
      /* 上锁时跳过 JSON 但不计入 failed：节点/实体仍要写进 vault，退出不该因此报错 */
      try { writeDataFileSync(payload.data); out.wrote++; }
      catch (err) { if (err && err.locked) out.locked = true; else out.failed++; out.error = String(err); }
    }
    for (const it of (payload && payload.nodes) || []) {
      try { writeVaultNodeSync(it.wsName, it.tlName, it.node); out.wrote++; } catch (err) { out.failed++; out.error = String(err); }
    }
    for (const it of (payload && payload.entities) || []) {
      try { writeVaultEntitySync(it.wsName, it.typeName, it.entity); out.wrote++; } catch (err) { out.failed++; out.error = String(err); }
    }
  } catch (err) {
    out.ok = false;
    out.error = String(err);
  }
  if (out.failed) out.ok = false;
  e.returnValue = out;
});

/* ── IPC: 导入图片到 vault assets（弹文件框 → 复制到 VAULT_DIR/assets → 返回相对路径，供 markdown `![alt](path)`）── */
ipcMain.handle('vault:importImage', async () => {
  try {
    const res = await dialog.showOpenDialog(mainWin, {
      title: '选择要插入的图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] }],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    const src = res.filePaths[0];
    const ext = path.extname(src).toLowerCase();
    const assetsDir = path.join(VAULT_DIR(), 'assets');
    if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
    /* 唯一文件名：时间戳+原文件名，避免跨节点同名覆盖。
       空白也换成下划线：markdown 图片目标在空白处会被截断，
       `![](assets/1_my pic.png)` 会退化成普通文本（Windows 截图名常带空格）。 */
    const base = path.basename(src, ext).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_');
    const name = `${Date.now()}_${base}${ext}`;
    const dst = path.join(assetsDir, name);
    fs.copyFileSync(src, dst);
    /* 返回 vault 相对路径（assets/name），markdown 用相对路径存，外部 Obsidian 可读 */
    return { ok: true, path: `assets/${name}` };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: 监听 vault 目录变化（外部 Obsidian 改 .md → 推送 vault-changed，供前端重新读文件为源）── */
let vaultWatcher = null, watchTimer = null;
ipcMain.handle('vault:watch', () => {
  try {
    const root = VAULT_DIR();
    /* vault 根不存在时**先建再监听**，不能直接失败退出。
       首次启动、或用户把 LINGKUANG_VAULT 指到一个还没建的目录时，它必然不存在；
       而「应用自己把 vault 建出来」是常态（第一次保存节点/实体就 mkdir）。
       以前这里直接 return ok:false，渲染层那句 `vaultWatch().catch(() => {})` 只接 reject、
       接不住 ok:false —— 于是**整个会话都不会有监听**，外部改的 .md 一律不回扫，
       直到下次重启才恢复（界面上没有任何提示）。
       实测：空目录起步的实例跑 tools/e2e/entity-vault.cjs 必挂 ★5/★6（外部改字段/正文
       回扫进活 UI），而 vault 目录已存在的实例全过 —— 差别就在这一行。 */
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
    if (vaultWatcher) return { ok: true };
    vaultWatcher = fs.watch(root, { recursive: true }, (ev, file) => {
      if (!file || !file.endsWith('.md')) return;
      /* 防抖：连续改动合并为一次推送 */
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        if (mainWin && mainWin.webContents) mainWin.webContents.send('vault-changed', { ev, file });
      }, 400);
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});
ipcMain.handle('vault:unwatch', () => {
  if (vaultWatcher) { vaultWatcher.close(); vaultWatcher = null; }
  clearTimeout(watchTimer);
  return { ok: true };
});

/* ── IPC: 灵框助手的「文件夹手」—— 灵框**外**的文件读写（片 1）
   （用户 2026-09-28：「可以写，我想要灵框成为一个功能完备的AI」；范围他只勾了「文件读写」，
     安全档选了「白名单目录默认只读；写灵框外一律逐次确认」）──
   目的：助手要能整理素材 —— 读一份人物表、把设定导成 txt、往他自己的笔记目录里写点东西。
   三道门（按重要性排，改这里之前先读这一整段）：
     ① **白名单**（本段）：只有 roots 里的目录能碰。内置一条 = vault（恒在、可写）；其余由创作者在对话框里
        亲手添加、**默认只读**。清单落盘 userData/agent-roots.json（与设置分开存：这是"你能碰哪些目录"的
        授权清单，看得见、可手改、可删）。
     ② **路径校验在主进程做**（`fsMatchRoot`）：realpath 归一之后必须落在某个 root 里面 —— 软链、
        `..`、Windows 短名与大小写差异都在这里被拉平。渲染层那份前缀判断只用来"出卡片时说清这是什么"，
        **不是安全边界**。
     ③ **写另有一道闸**：灵框库以外的写，`src/ui/agent-tools.ts` 一律标 `needsConfirm` ——
        即便权限是「直接执行」也要创作者亲手点「应用」。本段的 `fs:write` 是最后一道：绕过渲染层也只写得到
        可写的 root 里面。
   测试后门：设了 `LINGKUANG_TEST_USERDATA` 的实例允许 `fs:add-root` 带 path 直接加（自动化点不了系统
   文件对话框）；正式运行**只认对话框选出来的目录** —— 目录授权是创作者的动作，不能让渲染层替他做。 */
const FS_ROOTS_FILE = () => path.join(app.getPath('userData'), 'agent-roots.json');
const FS_READ_MAX = 2 * 1024 * 1024;   /* 单文件读取上限 2 MB（再大就不是"文本素材"了） */
const FS_WRITE_MAX = 4 * 1024 * 1024;  /* 一次写入上限 4 MB */
const FS_SEARCH_HITS = 60;             /* 搜索命中上限 */
const FS_WALK_MAX = 4000;              /* 一次搜索最多看多少个文件 */
const FS_SKIP_DIRS = new Set(['node_modules', '.git', '.trash', 'dist', 'app-dist', '__pycache__']);
const FS_TEXT_EXT = /\.(md|markdown|txt|json|jsonl|csv|tsv|log|ini|toml|yml|yaml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|vue|py|sh|ps1|bat|srt|ass|vtt|tex|ris|bib)$/i;

function fsRootsList() {
  const out = [{ path: VAULT_DIR(), label: '灵框库（vault）', write: true, builtin: true }];
  let raw = [];
  try {
    const j = JSON.parse(fs.readFileSync(FS_ROOTS_FILE(), 'utf8'));
    if (Array.isArray(j)) raw = j;
  } catch (e) { raw = []; }
  for (const r of raw) {
    if (!r || typeof r.path !== 'string' || !r.path) continue;
    out.push({ path: r.path, label: r.label || path.basename(r.path) || r.path, write: !!r.write });
  }
  return out;
}
/** userData 里那份（**不含**内置 vault）—— 增删改都写它，别把"有效清单"直接存回去 */
function fsRootsExtra() {
  return fsRootsList().filter((r) => !r.builtin).map((r) => ({ path: r.path, label: r.label, write: r.write }));
}
function fsRootsSave(list) {
  const dir = path.dirname(FS_ROOTS_FILE());
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(FS_ROOTS_FILE(), JSON.stringify(list, null, 2), 'utf8');
}
function fsRootsPublic() {
  return fsRootsList().map((r) => ({ path: r.path, label: r.label, write: r.write, builtin: !!r.builtin, exists: fs.existsSync(r.path) }));
}
/** 归一成「小写 + 正斜杠 + 去尾斜杠」。目标还不存在（新建文件）时退化为"最近的已存在祖先 + 余下段"，
    否则 realpathSync 会当场抛。段数上限防异常输入转死循环。 */
function fsNorm(p) {
  let cur = path.resolve(String(p));
  const tail = [];
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(cur)) {
      let real = cur;
      try { real = fs.realpathSync(cur); } catch (e) { real = cur; }
      const all = tail.length ? path.join(real, ...tail) : real;
      return all.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  return path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
/** 这个路径落在哪个 root 里（needWrite 时只认可写的 root）；不在任何 root 里 = null */
function fsMatchRoot(p, needWrite) {
  if (!p || !path.isAbsolute(String(p))) return null;
  const t = fsNorm(p);
  for (const r of fsRootsList()) {
    if (needWrite && !r.write) continue;
    const root = fsNorm(r.path);
    if (t === root || t.startsWith(root + '/')) return r;
  }
  return null;
}
const fsErr = (msg) => ({ ok: false, error: msg });

ipcMain.handle('fs:roots', () => ({ ok: true, roots: fsRootsPublic() }));

ipcMain.handle('fs:add-root', async (e, payload) => {
  /* ⭐ 容错：`{path}` 是渲染层的正规形状（`src/ui/agent-fs.ts` 的 `fsAddRoot`），**裸字符串也认** ——
     手工/自动化调 `lingkuangAPI.fs.addRoot('C:/x')` 时不会掉进下面"不给 path 就弹系统对话框"那条分支
     （隐藏窗口里那个对话框会一直挂着，调用方永远等不到回话；2026-10-11 的 DSML 套件就是这么吊死的）。 */
  let p = typeof payload === 'string' ? payload
    : (payload && typeof payload.path === 'string' ? payload.path : '');
  if (!p) {
    const opts = { title: '选一个助手能看的文件夹', properties: ['openDirectory', 'createDirectory'] };
    /* 有主窗口就以它为父（对话框居中在窗口上）；没有就退成不带父窗口的调用 */
    const r = mainWin ? await dialog.showOpenDialog(mainWin, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true, roots: fsRootsPublic() };
    p = r.filePaths[0];
  } else if (!String(p).trim()) {
    return fsErr('要加哪个文件夹？给我一个完整路径');
  } else {
    /* 带 path 的形态是**提议卡片那条路**（助手提 `allow_folder` 动作 ⇒ 创作者点「应用」才走到这里）。
       ⚠️ 为什么敢让渲染层递路径：**人还在环里** —— 提示词注入最多让模型"提一张卡片"，
       落不落盘由创作者点那一下决定；而且**加进来的目录一律只读**（要可写还得他再去点一下）。
       白名单因此仍然是"创作者亲手交出来的目录清单"，只是入口多了一个更省事的。
       对话框那条 UI 路径（不给 path）永远也在，见上。（e2e 也靠这条：测试实例之外带 path 现在合法） */
  }
  let st = null;
  try { st = fs.statSync(p); } catch (err) { return fsErr('这个路径不存在：' + p); }
  if (!st.isDirectory()) return fsErr('要选一个文件夹，不是文件：' + p);
  const abs = path.resolve(p);
  const list = fsRootsExtra();
  if (list.some((r) => fsNorm(r.path) === fsNorm(abs))) return { ok: true, roots: fsRootsPublic(), existed: true };
  list.push({ path: abs, label: path.basename(abs) || abs, write: false });   /* ⭐ 默认只读 */
  fsRootsSave(list);
  return { ok: true, roots: fsRootsPublic() };
});

ipcMain.handle('fs:remove-root', (e, p) => {
  const abs = path.resolve(String(p || ''));
  if (fsNorm(abs) === fsNorm(VAULT_DIR())) return fsErr('灵框库不能从清单里去掉 —— 助手的基本工作区就是它');
  fsRootsSave(fsRootsExtra().filter((r) => fsNorm(r.path) !== fsNorm(abs)));
  return { ok: true, roots: fsRootsPublic() };
});

ipcMain.handle('fs:set-root-write', (e, payload) => {
  const abs = path.resolve(String((payload && payload.path) || ''));
  if (fsNorm(abs) === fsNorm(VAULT_DIR())) return fsErr('灵框库本来就是可写的');
  const list = fsRootsExtra();
  const hit = list.find((r) => fsNorm(r.path) === fsNorm(abs));
  if (!hit) return fsErr('清单里没有这个文件夹');
  hit.write = !!(payload && payload.write);
  fsRootsSave(list);
  return { ok: true, roots: fsRootsPublic() };
});

ipcMain.handle('fs:list', (e, payload) => {
  const p = (payload && payload.path) ? String(payload.path) : VAULT_DIR();
  const root = fsMatchRoot(p, false);
  if (!root) return fsErr('这个路径不在助手能看的文件夹里：' + p);
  try {
    if (!fs.existsSync(p)) return fsErr('没有这个文件夹：' + p);
    if (!fs.statSync(p).isDirectory()) return fsErr('这不是文件夹，用 read_file 读它：' + p);
    const out = [];
    for (const d of fs.readdirSync(p, { withFileTypes: true })) {
      if (d.name.startsWith('.')) continue;   /* 点文件一律不给看（.git / .obsidian / 各种缓存） */
      const full = path.join(p, d.name);
      let sz = 0, mt = 0;
      try { const s = fs.statSync(full); sz = s.size; mt = s.mtimeMs; } catch (err) { continue; }
      out.push({ name: d.name, dir: d.isDirectory(), size: sz, mtime: mt, write: !!fsMatchRoot(full, true) });
    }
    out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'zh') : a.dir ? -1 : 1));
    return { ok: true, path: p, root: { label: root.label, write: root.write }, entries: out.slice(0, 300) };
  } catch (err) { return fsErr(String(err.message || err)); }
});

ipcMain.handle('fs:read', (e, payload) => {
  const p = (payload && payload.path) ? String(payload.path) : '';
  if (!fsMatchRoot(p, false)) return fsErr('这个路径不在助手能看的文件夹里：' + p + '（要读它，得让创作者把这个文件夹交给助手：面板「助手 → 文件夹 → ＋ 添加文件夹」，或者提一个 allow_folder 动作让他点一下「应用」）');
  try {
    const st = fs.statSync(p);
    if (st.isDirectory()) return fsErr('这是个文件夹，用 list_files 列它：' + p);
    if (st.size > FS_READ_MAX) return fsErr('文件太大（' + Math.round(st.size / 1024) + ' KB）：一次只读 2 MB 以内的文本');
    const buf = fs.readFileSync(p);
    if (buf.includes(0)) return fsErr('这看起来是二进制文件，读不了');
    return { ok: true, path: p, size: st.size, text: buf.toString('utf8') };
  } catch (err) { return fsErr(String(err.message || err)); }
});

ipcMain.handle('fs:search', (e, payload) => {
  const p = (payload && payload.path) ? String(payload.path) : VAULT_DIR();
  const q = (payload && payload.q) ? String(payload.q) : '';
  if (!q.trim()) return fsErr('要搜什么？（q）');
  if (!fsMatchRoot(p, false)) return fsErr('这个路径不在助手能看的文件夹里：' + p + '（要读它，得让创作者把这个文件夹交给助手：面板「助手 → 文件夹 → ＋ 添加文件夹」，或者提一个 allow_folder 动作让他点一下「应用」）');
  const need = q.toLowerCase();
  const hits = [];
  let seen = 0;
  const walk = (dir, depth) => {
    if (hits.length >= FS_SEARCH_HITS || seen > FS_WALK_MAX || depth > 8) return;
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { return; }
    for (const d of items) {
      if (hits.length >= FS_SEARCH_HITS || seen > FS_WALK_MAX) return;
      if (d.name.startsWith('.')) continue;
      if (d.isDirectory()) {
        if (FS_SKIP_DIRS.has(d.name)) continue;
        walk(path.join(dir, d.name), depth + 1);
        continue;
      }
      seen++;
      if (!FS_TEXT_EXT.test(d.name)) continue;
      const full = path.join(dir, d.name);
      let st = null;
      try { st = fs.statSync(full); } catch (err) { continue; }
      if (st.size > 512 * 1024) continue;
      let text = '';
      try { text = fs.readFileSync(full, 'utf8'); } catch (err) { continue; }
      const rel = path.relative(p, full) || d.name;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < FS_SEARCH_HITS; i++) {
        if (lines[i].toLowerCase().includes(need)) hits.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 200) });
      }
    }
  };
  try {
    walk(p, 0);
    return { ok: true, path: p, q, hits, scanned: seen };
  } catch (err) { return fsErr(String(err.message || err)); }
});

ipcMain.handle('fs:write', (e, payload) => {
  const p = (payload && payload.path) ? String(payload.path) : '';
  const text = payload && typeof payload.text === 'string' ? payload.text : '';
  const mode = payload && payload.mode === 'append' ? 'append' : 'overwrite';
  if (!p) return fsErr('要写哪个文件？（path）');
  if (Buffer.byteLength(text, 'utf8') > FS_WRITE_MAX) return fsErr('一次写的太多了（超过 4 MB）');
  const root = fsMatchRoot(p, true);
  if (!root) {
    const ro = fsMatchRoot(p, false);
    return fsErr(ro
      ? '「' + ro.label + '」是只读的 —— 要往那儿写，得先在助手面板的「文件夹」里把它改成可写'
      : '这个路径不在助手能写的文件夹里：' + p + '（要让助手能写这儿，得先把这个文件夹交给它：面板「助手 → 文件夹 → ＋ 添加文件夹」再点成「可写」，或者提一个 allow_folder 动作让他点一下「应用」—— 之后每次写仍然要你逐次点「应用」）');
  }
  try {
    const full = path.resolve(p);
    if (fs.existsSync(full) && fs.statSync(full).isDirectory()) return fsErr('这是个文件夹，不能当文件写：' + p);
    const dir = path.dirname(full);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (mode === 'append') fs.appendFileSync(full, text, 'utf8');
    else fs.writeFileSync(full, text, 'utf8');
    return { ok: true, path: full, bytes: Buffer.byteLength(text, 'utf8'), mode };
  } catch (err) { return fsErr(String(err.message || err)); }
});

/* 删一个文件（片 3，2026-10-12 用户：「你没给AI配置删除和创建的工具吗」）。
   ⭐ 不走 `fs.unlinkSync`，走 `shell.trashItem()` —— 进 **Windows 回收站**，创作者自己能捞回来。
   （灵框库里的删除另有一条路：`vault:delete-*` 把 .md 移进 `vault/.trash/` + index.json 登记，
   渲染层的 `delete_entity` / `delete_node` 走那条 —— 因为灵框是"文件为源"，只删文件不同步 store 会复活。）
   三道门：① 必须落在一个**可写**的白名单文件夹里（删除是写操作）；② 只删**文件** —— 目录一律拒
   （递归删一棵树太容易出事，真要删目录请创作者自己在资源管理器里删）；③ 删之前 `statSync` 确认它真在。 */
ipcMain.handle('fs:delete', async (e, payload) => {
  const p = (payload && payload.path) ? String(payload.path) : '';
  if (!p) return fsErr('要删哪个文件？（path）');
  const root = fsMatchRoot(p, true);
  if (!root) {
    const ro = fsMatchRoot(p, false);
    return fsErr(ro
      ? '「' + ro.label + '」是只读的 —— 要删里面的文件，得先在助手面板的「文件夹」里把它改成可写'
      : '这个路径不在助手能碰的文件夹里：' + p + '（要删它，得先把这个文件夹交给助手：面板「助手 → 文件夹 → ＋ 添加文件夹」再点成「可写」，或者提一个 allow_folder 动作让他点一下「应用」）');
  }
  try {
    const full = path.resolve(p);
    const st = fs.statSync(full);
    if (st.isDirectory()) return fsErr('这是个文件夹 —— 助手只删文件，不整棵删。要清空目录请创作者自己在资源管理器里删：' + p);
    await shell.trashItem(full);
    return { ok: true, path: full, bytes: st.size, label: root.label };
  } catch (err) { return fsErr(String(err.message || err)); }
});

/* ── IPC: 助手的「批量导入手」：一次读一批 + 导入进度（片 4，2026-10-15）────────
   用户原话：「**话说为什么他干活了这么久但是我一个节点都没看到**」。
   只读取证（`%APPDATA%\lingkuang\agent\sessions.json` 主会话 120 条）：模型要求过的动作 =
   list_files 60 次 / read_file 29 次 / list_nodes 3 / list_entities 1，**写入类一次都没有**；
   它自己那句计划是「先把内容全摸清，再一次性建条目」，而真能发给模型的只有最近十几条消息
   （`HISTORY_SEND = 16`）⇒ 读到后面忘了前面、回头重读，永远到不了"建"那一步。
   ⇒ 根治不是催它，是给它一件趁手的家伙：
     · `fs:read-many`：一次读**一批**（默认读"还没读过的下一批"），把"搬一整个资料库"从几十轮压到几轮；
     · 已读清单落盘 `userData/agent-imports.json` ⇒ "重复读同一批"从机制上消失；
     · `fs:import-status`：整库 N 个文本文件 / 已读 M / 还剩 K / 下一批是谁 —— 模型随时看得见进度。
   安全姿势与其余 `fs:*` 一字不差：每条路径都过 `fsMatchRoot(p, false)`（读不改盘，只读就够），
   只碰白名单里的**文本文件**（`FS_TEXT_EXT`、跳过点文件 / `FS_SKIP_DIRS` / 512 KB 以上）。 */
const FS_IMPORT_FILE = () => path.join(app.getPath('userData'), 'agent-imports.json');
const FS_BATCH_FILES = 12;      /* 一批最多读几个文件 */
const FS_BATCH_CHARS = 12000;   /* 一批正文总字数上限（喂多了模型自己也看不见 —— 窗口就那么大） */
const FS_BATCH_FILE_CAP = 6000; /* 单个文件最多给多少字（和 read_file 的 FILE_READ_CAP 一个口径） */

function fsImportedLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(FS_IMPORT_FILE(), 'utf8'));
    return {
      read: new Set(Array.isArray(j && j.read) ? j.read.map((x) => fsNorm(String(x))) : []),
      /* ⭐ 2026-10-16（第八十八轮，用户：「有时候会断」+ 真机会话取证）：记住**正在导入哪个文件夹** ——
         不给 `dir` 的 `read_many` / `import_status` 接着用它。真机实测：他给助手加了 `D:\Desktop`
         之后，"读下一批"把**整个桌面**的文本都算进范围（144 → 199），连高数作业和分数表都当成
         素材读进来了。范围该跟着"他正在搬的那个库"走，不是"所有授权文件夹一起排队"。 */
      scope: typeof (j && j.scope) === 'string' ? j.scope : '',
    };
  } catch (e) { return { read: new Set(), scope: '' }; }
}
function fsImportedSave(state) {
  try {
    fs.mkdirSync(path.dirname(FS_IMPORT_FILE()), { recursive: true });
    fs.writeFileSync(FS_IMPORT_FILE(), JSON.stringify({ read: [...state.read], scope: state.scope || '' }, null, 2), 'utf8');
  } catch (e) { /* 清单存不下不该拦住读文件 —— 顶多下一轮重读一遍 */ }
}
/** 这些 root 里所有能当"素材"的文本文件（跳过点文件 / 依赖目录 / 超大文件），按路径排序 */
function fsTextFiles(roots) {
  const out = [];
  let seen = 0;
  const walk = (dir, depth) => {
    if (seen > FS_WALK_MAX || depth > 8) return;
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const d of items) {
      if (seen > FS_WALK_MAX) return;
      if (d.name.startsWith('.')) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (FS_SKIP_DIRS.has(d.name)) continue;
        walk(full, depth + 1);
        continue;
      }
      seen++;
      if (!FS_TEXT_EXT.test(d.name)) continue;
      let st = null;
      try { st = fs.statSync(full); } catch (e) { continue; }
      if (!st.isFile() || st.size > 512 * 1024) continue;
      out.push(full);
    }
  };
  for (const r of roots) walk(r.path, 0);
  out.sort((a, b) => a.localeCompare(b, 'zh'));
  return out;
}
/** 批量读取的范围：给了 dir 就只在那一个文件夹里（也得过白名单）；**没给就用 `scope`**
 *  （上一次指定过的那个文件夹）；两者都没有才退化成"全部根"。
 *  ⭐ 第八十八轮：`scope` 是"我正在搬的这个库"—— 没有它的话，创作者一旦把桌面交给助手，
 *  "读下一批"就会把整个桌面的文本一起读进来（真机实测：144 → 199，读到高数作业）。 */
function fsBatchRoots(dir, scope) {
  const want = dir || scope || '';
  if (!want) return { ok: true, roots: fsRootsList(), scope: '' };
  if (!fsMatchRoot(want, false)) {
    /* 记着的那个文件夹没了 / 不再授权 ⇒ **退回全部根**（不能因为一条过期记忆就报错挡住读取） */
    if (!dir && scope) return { ok: true, roots: fsRootsList(), scope: '' };
    return { ok: false, error: '这个文件夹不在助手能看的文件夹里：' + want + '（要让助手读它，得先把这个文件夹交给它：面板「助手 → 文件夹 → ＋ 添加文件夹」，或者提一个 allow_folder 动作让创作者点一下「应用」）' };
  }
  let isDir = false;
  try { isDir = fs.statSync(want).isDirectory(); } catch (e) { return { ok: false, error: '没有这个文件夹：' + want }; }
  if (!isDir) return { ok: false, error: '这不是文件夹（读单个文件用 read_file）：' + want };
  return {
    ok: true,
    roots: [{ path: path.resolve(want), label: path.basename(want) || want, write: !!fsMatchRoot(want, true) }],
    scope: fsNorm(want),
  };
}

ipcMain.handle('fs:import-status', (e, payload) => {
  /* 容错：`{path}` 是渲染层的正规形状；**裸字符串也认**（与 `fs:add-root` 同一条规矩 ——
     手工/自动化调 `lingkuangAPI.fs.importStatus('C:/x')` 时不会静悄悄退化成"扫全部根"）。 */
  const dir = typeof payload === 'string' ? payload : ((payload && payload.path) ? String(payload.path) : '');
  const state = fsImportedLoad();
  const r = fsBatchRoots(dir, state.scope);
  if (!r.ok) return fsErr(r.error);
  if (r.scope && r.scope !== state.scope) { state.scope = r.scope; fsImportedSave(state); }
  const all = fsTextFiles(r.roots);
  const unread = all.filter((p) => !state.read.has(fsNorm(p)));
  return {
    ok: true,
    total: all.length,
    read: all.length - unread.length,
    remaining: unread.length,
    next: unread.slice(0, 5),
    roots: r.roots.map((x) => x.path),
    scope: r.scope,
  };
});

ipcMain.handle('fs:read-many', (e, payload) => {
  const a = (payload && typeof payload === 'object') ? payload : {};
  const again = a.again === true || a.again === 'true';
  /* 裸字符串 = 「就读这个文件夹」(与 import-status / add-root 一致) */
  const dir = typeof payload === 'string' ? payload : (a.dir ? String(a.dir) : (a.path ? String(a.path) : ''));
  const state = fsImportedLoad();
  const r = fsBatchRoots(dir, state.scope);
  if (!r.ok) return fsErr(r.error);
  const roots = r.roots;
  /* ⭐ 第八十八轮：这次要是明确给了文件夹，就把它记成"正在导入的那个" —— 之后不给 dir 的
     `read_many` / `import_status` 都接着在这个文件夹里数、读。 */
  if (r.scope && r.scope !== state.scope) { state.scope = r.scope; fsImportedSave(state); }
  const limit = Math.max(1, Math.min(Number(a.limit) || FS_BATCH_FILES, 40));
  const budget = Math.max(2000, Math.min(Number(a.chars) || FS_BATCH_CHARS, 40000));
  const imported = state.read;
  const all = fsTextFiles(roots);

  const outside = [];
  const already = [];
  let picked = [];
  const wanted = Array.isArray(a.paths) ? a.paths.map((x) => String(x)).filter(Boolean) : [];
  if (wanted.length) {
    for (const p of wanted) {
      if (!fsMatchRoot(p, false)) { outside.push(p); continue; }
      if (!again && imported.has(fsNorm(p))) { already.push(p); continue; }
      if (!picked.includes(p)) picked.push(p);
    }
  } else {
    picked = all.filter((p) => again || !imported.has(fsNorm(p)));
  }
  picked = picked.slice(0, limit);

  const files = [];
  let used = 0;
  let stopForBudget = false;
  for (const p of picked) {
    const left = budget - used;
    if (left < 400) { stopForBudget = true; break; }
    let st = null;
    let text = '';
    try {
      st = fs.statSync(p);
      if (!st.isFile()) continue;
      const buf = fs.readFileSync(p);
      if (buf.includes(0)) continue;           /* 二进制（改了扩展名的图/压缩包）跳过 */
      text = buf.toString('utf8');
    } catch (err) { continue; }
    const cap = Math.min(FS_BATCH_FILE_CAP, left);
    const truncated = text.length > cap;
    const body = truncated ? text.slice(0, cap) : text;
    const owner = fsMatchRoot(p, false) || roots[0];
    files.push({
      path: p,
      name: path.basename(p),
      rel: path.relative(owner.path, p) || path.basename(p),
      size: st.size,
      chars: text.length,
      truncated,
      text: body,
    });
    used += body.length;
    if (!again) imported.add(fsNorm(p));
  }
  if (!again && files.length) fsImportedSave(state);

  const unread = all.filter((p) => !imported.has(fsNorm(p)));
  return {
    ok: true,
    files,
    again,
    outside,
    already: already.slice(0, 20),
    stopped: stopForBudget,
    roots: roots.map((x) => ({ path: x.path, label: x.label, write: x.write })),
    scope: r.scope,
    total: all.length,
    read: all.length - unread.length,
    remaining: unread.length,
    next: unread.slice(0, 5),
  };
});

/* ── IPC: 助手的「联网手」：搜索 + 抓网页（片 2，2026-09-29）──────────────
   用户原话：「把能做的东西都写了吧…联网搜索还有拖入文件到会话什么的」。范围仍然只加了**联网搜索/抓网页**：
   没有 shell、没有 MCP 客户端。

   ⭐ 分工与 fs 那条一致：**主进程是唯一出手的人**（渲染进程直连第三方会被 CORS 拦，见 BUGS 第六十四轮
   Ollama `Origin: null` 403 那条教训）。渲染层只负责把话说给模型听（`src/ui/agent-web.ts`）。
   ⚠️ 不需要任何 key：搜走 Bing 的 RSS 端点（`?format=rss`，纯 XML，好解析、不挑 UA），
   拿不到就用 DuckDuckGo 的 html 端点兜底。密钥类服务（Brave/Tavily/firecrawl）都**不**接 —— 那要创作者配 key，
   而这一轮的目的是"开箱能用"。
   ⚠️ 安全：只认 http/https；**本机与私网地址一律不抓**（助手不该被用来戳局域网里的服务）；
   测试实例例外（`LINGKUANG_TEST_USERDATA` 存在时放行 —— e2e 靠 127.0.0.1 上的夹具服务器验解析）。 */
const WEB_TIMEOUT_MS = 12000;
const WEB_TEXT_MAX = 12000;
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) LingKuang/3.0 (assistant)';

/** 网址能不能抓：语法 + 协议 + 私网三关。返回 '' = 放行，否则是给模型看的人话。 */
function webBlocked(raw) {
  let u = null;
  try { u = new URL(String(raw || '')); } catch (err) { return '这个网址看不懂：' + raw; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '只认 http/https 的网址（不碰本地文件和其他协议）：' + raw;
  if (process.env.LINGKUANG_TEST_USERDATA) return '';   /* 测试实例：放行本地夹具 */
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const priv = h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0'
    || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  return priv ? '这是本机/内网地址，助手不去碰它：' + u.host : '';
}

/** 抓一个网址的文本（搜索与抓网页共用）：超时、看 content-type、限长。 */
async function webGet(url, opt = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), WEB_TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': WEB_UA,
        'Accept': opt.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (!r.ok) return { ok: false, error: '那个网址回了 http ' + r.status + (r.status === 404 ? '（页面没了）' : '') };
    const body = await r.text();
    return { ok: true, body, type: String(r.headers.get('content-type') || ''), finalUrl: r.url || url };
  } catch (err) {
    const msg = err && err.name === 'AbortError' ? '等太久（' + Math.round(WEB_TIMEOUT_MS / 1000) + ' 秒）没回应' : String((err && err.message) || err);
    /* Node 的 fetch 失败只给一句 "fetch failed"，真正的原因在 `err.cause`（ENOTFOUND / ECONNREFUSED / 证书…）。
       不带出来，模型与创作者都只能看到干巴巴四个字。 */
    const cause = err && err.cause ? (err.cause.code || err.cause.message) : '';
    return { ok: false, error: '连不上：' + msg + (cause ? '（' + cause + '）' : '') };
  } finally { clearTimeout(timer); }
}

const webDecode = (s) => String(s || '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–')
  .replace(/&hellip;/g, '…').replace(/&amp;/g, '&')
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return m; } })
  .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(Number(d)); } catch (e) { return m; } });

/** HTML → 人话文本：先剁 script/style/注释，再把块级标签换成换行，最后合空白。 */
function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article)[^>]*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = webDecode(s).replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/** 解析 Bing 的 RSS（`<item><title>…</title><link>…</link><description>…</description></item>`）。
 *  ⚠️ 不引 XML 库：这个格式极稳，正则够用（而且 XML 解析器在 asar 里多一个依赖也多一份麻烦）。 */
function parseRssItems(xml, limit) {
  const out = [];
  const blocks = String(xml || '').split(/<item[ >]/i).slice(1);
  for (const b of blocks) {
    const pick = (tag) => {
      const m = b.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
      if (!m) return '';
      return webDecode(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim();
    };
    const title = pick('title');
    const link = pick('link');
    const desc = pick('description');
    if (!title && !link) continue;
    out.push({ title: title || link, url: link, snippet: desc });
    if (out.length >= limit) break;
  }
  return out;
}

/** DuckDuckGo 的 html 端点兜底：结果在 `<a class="result__a" href="…">标题</a>` 里。
 *  （DDG 会给限流页 —— 拿不到就如实回"没搜到"，别编。） */
function parseDdgItems(html, limit) {
  const out = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < limit) {
    let url = webDecode(m[1]);
    const wrapped = url.match(/[?&]uddg=([^&]+)/);
    if (wrapped) { try { url = decodeURIComponent(wrapped[1]); } catch (e) { /* 原样 */ } }
    const title = htmlToText(m[2]).trim();
    if (title && url) out.push({ title, url, snippet: '' });
  }
  return out;
}

ipcMain.handle('web:search', async (e, payload) => {
  const q = String((payload && payload.q) || '').trim();
  const limit = Math.min(Math.max(Number((payload && payload.limit) || 6) || 6, 1), 10);
  if (!q) return { ok: false, error: '要搜什么？（q）' };
  const enc = encodeURIComponent(q);
  /* 测试实例可以指定一个夹具端点（e2e 拿 127.0.0.1 上的假 Bing RSS 验解析） */
  const engines = process.env.LINGKUANG_TEST_WEB_SEARCH
    ? [{ name: '测试夹具', url: process.env.LINGKUANG_TEST_WEB_SEARCH.replace('{q}', enc), kind: 'rss' }]
    : [
      { name: 'Bing', url: 'https://www.bing.com/search?format=rss&count=' + limit + '&q=' + enc, kind: 'rss' },
      { name: 'DuckDuckGo', url: 'https://html.duckduckgo.com/html/?q=' + enc, kind: 'ddg' },
    ];
  let lastErr = '';
  for (const eng of engines) {
    const r = await webGet(eng.url, { accept: eng.kind === 'rss' ? 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8' : 'text/html,*/*;q=0.8' });
    if (!r.ok) { lastErr = eng.name + '：' + r.error; continue; }
    const results = (eng.kind === 'rss' ? parseRssItems(r.body, limit) : parseDdgItems(r.body, limit)).slice(0, limit);
    if (results.length) return { ok: true, q, engine: eng.name, results };
    lastErr = eng.name + '：没给出结果';
  }
  return { ok: false, error: '这次没搜到（' + (lastErr || '引擎都没回话') + '）。换个说法，或者用 web_fetch 直接开一个你知道的网址。' };
});

ipcMain.handle('web:fetch', async (e, payload) => {
  const raw = String((payload && payload.url) || '').trim();
  if (!raw) return { ok: false, error: '要开哪个网页？（url）' };
  /* ⚠️ 只在**完全没写协议**时补 https://（形如 `example.com/a` 的省事写法）。
     已带 scheme 的原样交给 webBlocked() 判 —— 否则 `file:///C:/…` 会被补成 `https://file:///C:/…`、
     协议门形同虚设（那条 URL 的 host 恰好是 "file"，后面只会变成一个连不上的怪域名）。 */
  const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw;
  const bad = webBlocked(url);
  if (bad) return { ok: false, error: bad };
  const r = await webGet(url);
  if (!r.ok) return { ok: false, error: r.error };
  const type = r.type.toLowerCase();
  const head = r.body.slice(0, 4000);
  const titleM = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleM ? htmlToText(titleM[1]).slice(0, 200) : '';
  const isHtml = /html|xml/.test(type) || /^\s*<(?:!doctype|html)/i.test(head);
  /* 文本类放行（含 JSON / XML / RSS / JS 这些 `application/*` 的"其实是文本"的类型）——
     模型偶尔要开一个接口地址；图片 / PDF / 压缩包才拒。 */
  const textish = /^text\//.test(type) || /json|xml|rss|atom|javascript|ecmascript|x-sh|x-yaml/.test(type);
  if (!isHtml && !textish && type) {
    return { ok: false, error: '这不是网页文本（content-type: ' + type + '）—— 图片/PDF/压缩包读不了' };
  }
  /* ⚠️ 跟了跳转之后再确认一次落点：`redirect:'follow'` 时最终网址可能是内网地址
     （请求已经发出去了，但**内容不许交出去**）。 */
  const hop = webBlocked(r.finalUrl || url);
  if (hop) return { ok: false, error: '那个网址跳到了不该去的地方，内容没取：' + hop };
  const full = isHtml ? htmlToText(r.body) : r.body;
  const truncated = full.length > WEB_TEXT_MAX;
  return { ok: true, url: r.finalUrl, title, text: truncated ? full.slice(0, WEB_TEXT_MAX) : full, chars: full.length, truncated };
});

/* ── IPC: read the character lib ───────────────────────────── */
/* 词库有两个位置：
   - LIB_SEED：随包分发的只读种子（__dirname/data/character_lib.json）。
   - LIB_FILE：用户可写副本（userData/character_lib.json）。
   打包后 __dirname 位于 app.asar 内部，asar 是只读归档，往里写会失败；
   而项目约定「数据写 %APPDATA%\lingkuang\，不写项目目录」。所以读优先用户副本、
   缺失时回落到种子，写一律写用户副本。 */
/* ── IPC: 灵框助手的落盘（对话历史 + 长期记忆） ──────────────────────────
   两份文件都在 userData 下（测试时跟着 LINGKUANG_TEST_DATA 走同一个临时目录）：
     agent/chat.json   对话历史
     agent/memory.json 长期记忆（偏好条目）
     agent/activity.json 创作者的操作流水（他最近改了什么 —— 助手据此知道他在忙什么）
   为什么用主进程写文件而不是 localStorage：① 这是**创作者资产**（助手记住了什么），
   要能像 vault 一样被备份、查看、手改；② localStorage 清缓存就没了、容量也小。 */
const AGENT_DIR = () => (process.env.LINGKUANG_TEST_DATA
  ? path.join(path.dirname(process.env.LINGKUANG_TEST_DATA), 'agent')
  : path.join(app.getPath('userData'), 'agent'));
const AGENT_CHAT_MAX = 200;
const AGENT_ACT_MAX = 80;
const agentFile = (name) => path.join(AGENT_DIR(), name);
function agentRead(name) {
  try { return JSON.parse(fs.readFileSync(agentFile(name), 'utf8')); } catch (e) { return null; }
}
ipcMain.handle('agent:load', () => {
  const chat = agentRead('chat.json');
  const memory = agentRead('memory.json');
  const activity = agentRead('activity.json');
  /* AI 工具的多会话（第 3.4 片）：一次全给渲染层，它自己决定选中哪一个 */
  const sessions = agentRead('sessions.json');
  return {
    ok: true,
    chat: Array.isArray(chat) ? chat : [],
    memory: Array.isArray(memory) ? memory : [],
    activity: Array.isArray(activity) ? activity : [],
    sessions: Array.isArray(sessions) ? sessions : [],
  };
});
ipcMain.handle('agent:save', (e, payload) => {
  try {
    fs.mkdirSync(AGENT_DIR(), { recursive: true });
    /* 「给了才写」：操作流水会单独调一次 agent:save（只带 activity），
       旧写法在没有 chat 时把 chat.json 写成空数组 —— 那就等于把对话历史抹了。 */
    if (Array.isArray(payload && payload.chat)) {
      /* 只留最近 AGENT_CHAT_MAX 条：历史是给「接着聊」用的，不是归档（归档在 vault / 备份里） */
      fs.writeFileSync(agentFile('chat.json'), JSON.stringify(payload.chat.slice(-AGENT_CHAT_MAX), null, 2), 'utf8');
    }
    if (Array.isArray(payload && payload.memory)) {
      fs.writeFileSync(agentFile('memory.json'), JSON.stringify(payload.memory, null, 2), 'utf8');
    }
    if (Array.isArray(payload && payload.activity)) {
      /* 流水是「近况」不是归档：留最近 AGENT_ACT_MAX 条就够模型判断他在忙什么 */
      fs.writeFileSync(agentFile('activity.json'), JSON.stringify(payload.activity.slice(-AGENT_ACT_MAX), null, 2), 'utf8');
    }
    if (Array.isArray(payload && payload.sessions)) {
      /* AI 工具的多会话（第 3.4 片）：每个会话自己的历史在渲染层已经裁过上限，
         这里只落盘、不再截，免得把「会话槽」整个吃掉。 */
      fs.writeFileSync(agentFile('sessions.json'), JSON.stringify(payload.sessions, null, 2), 'utf8');
    }
    return { ok: true };
  } catch (err) { return { ok: false, error: err.code || String(err) }; }
});

const LIB_SEED = () => path.join(__dirname, 'data', 'character_lib.json');
const LIB_FILE = () => path.join(app.getPath('userData'), 'character_lib.json');
ipcMain.handle('lib:load', () => {
  /* 用户副本存在但解析不了时，和世界观数据同样处理：先逐字节另存再回 ok:false，
     绝不让损坏的词库被下一次 lib:save 直接覆盖掉。种子解析失败没得救（只读、随包）。 */
  const mine = LIB_FILE();
  const useMine = fs.existsSync(mine);
  const f = useMine ? mine : LIB_SEED();
  let raw;
  try {
    raw = fs.readFileSync(f, 'utf8');
  } catch (e) {
    return { ok: false, error: e.code || String(e) };
  }
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    if (!useMine) return { ok: false, error: '种子词库解析失败：' + (e && e.message ? e.message : String(e)) };
    const corruptPath = preserveFile(mine, 'corrupt');
    notifyCorruptData('角色词库', 'character_lib.json', corruptPath, Buffer.byteLength(raw, 'utf8'), e);
    return { ok: false, error: 'JSON 解析失败：' + (e && e.message ? e.message : String(e)), corruptPath };
  }
});

/* ── IPC: read the user settings file ──────────────────────── */
ipcMain.handle('settings:load', () => {
  try {
    const raw = fs.readFileSync(SETTINGS_FILE(), 'utf8');
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    return { ok: false, error: e.code || String(e) };
  }
});

/* ── 内建默认格式定义（kind 直接对应格式；用户可在 formats.json 增改）── */
/* 字段允许的类型（与 src/store/types.ts 的 FieldType 对齐）。
   'list' 的值是数组，补默认值时必须给 [] 而不是 ''，否则编辑器按字符串渲染出空输入框。
   ⚠️ 这里的键是**节点种类**，跟**实体类型**（`src/store/entities.ts` 的 BUILTIN_ENTITY_TYPES：
   角色/地点/物品/组织/种族）是两套东西。名字一旦撞车，同一台机器上就会出现
   「主线/角色/」和「_设定/角色/」两个同名文件夹（用户 2026-09-13 报过：「我指的是角色，地点，
   物品等文件夹同时存在于主线与设定文件夹下，是bug」）——所以这里只留**事件类**的名字。 */
const FORMAT_TYPES = ['text', 'longtext', 'number', 'boolean', 'list'];
const DEFAULT_FORMATS = {
  事件: { id: '事件', name: '事件', fields: [
    { name: '起因', type: 'longtext' }, { name: '影响', type: 'longtext' },
  ] },
  战斗: { id: '战斗', name: '战斗', fields: [
    { name: '交战方', type: 'text' }, { name: '结果', type: 'text' },
  ] },
};

/* 节点固定属性的键（与 src/store/types.ts 的 NodeFixedKey 对齐）。结构体管理从 2026-10-24 起能改
   它们的显示名 / 顺序 / 隐藏，配置跟模板一起存在 formats.json 的 `props` 里 —— 读盘时必须**原样带过去**，
   否则「改一次、重启又变回默认」（旧版这里只挑 id/name/fields，正是那个后果）。 */
const FIXED_PROP_KEYS = ['title', 'time', 'precision', 'type', 'kind', 'desc'];

/* 读取格式定义：有用户文件就以**用户文件为准**，没有才用内建默认。
   旧实现是「内建 5 个 kind + 用户浅合并」（`merged[k] = { ...v, ...parsed[k] }`）——
   后果是**内建种类删不掉**：用户在「结构体管理」里删了「角色」，下次读又冒出来，
   而 formats.json 是整份写出的，本来就不需要兜底合并。
   现在：文件存在且能解析成对象 → 直接用（只做字段级规整）；否则回退内建默认。 */
function loadFormatsRaw() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FORMATS_FILE(), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length) {
      const out = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (!v || typeof v !== 'object') continue;
        const fields = Array.isArray(v.fields) ? v.fields : [];
        const entry = {
          id: String(v.id ?? k),
          name: String(v.name ?? k),
          /* 只保留认识的结构，顺手过滤空字段名（手改文件写出 `{name:''}` 会让面板出现空行） */
          fields: fields
            .filter((f) => f && typeof f.name === 'string' && f.name.trim())
            .map((f) => ({ name: String(f.name).trim(), type: FORMAT_TYPES.includes(f.type) ? f.type : 'text' })),
        };
        /* 固定属性的显示配置：只收认识的键；标签与 hidden 都是可选的，别写出空串/ false 污染文件 */
        if (Array.isArray(v.props)) {
          const props = [];
          for (const p of v.props) {
            if (!p || typeof p !== 'object' || !FIXED_PROP_KEYS.includes(p.key)) continue;
            const item = { key: p.key };
            if (typeof p.label === 'string' && p.label.trim()) item.label = p.label.trim();
            if (p.hidden === true) item.hidden = true;
            props.push(item);
          }
          if (props.length) entry.props = props;
        }
        out[k] = entry;
      }
      return out;
    }
    return { ...DEFAULT_FORMATS };
  } catch (e) {
    return { ...DEFAULT_FORMATS };
  }
}

ipcMain.handle('formats:load', () => {
  try {
    return { ok: true, data: loadFormatsRaw() };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: write the formats definition file ────────────────── */
ipcMain.handle('formats:save', (e, payload) => {
  try {
    const dir = path.dirname(FORMATS_FILE());
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(FORMATS_FILE(), JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: write the user settings file ─────────────────────── */
ipcMain.handle('settings:save', (e, payload) => {
  try {
    const dir = path.dirname(SETTINGS_FILE());
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── AI 引擎：本地 Ollama / OpenAI 兼容 API 双模式 ────────── */
const AI_DEFAULTS = { mode: 'ollama', baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b', apiKey: '' };

/* 从 settings.json 读 AI 配置，env 变量可兜底覆盖：
   LINGKUANG_AI_MODE=ollama|api  LINGKUANG_AI_BASE_URL  LINGKUANG_AI_MODEL  LINGKUANG_AI_API_KEY */
function aiConfig() {
  const cfg = Object.assign({}, AI_DEFAULTS);
  try {
    const raw = fs.readFileSync(SETTINGS_FILE(), 'utf8');
    const s = JSON.parse(raw);
    if (s && s.ai) Object.assign(cfg, s.ai);
  } catch (e) { /* first run: defaults */ }
  if (process.env.LINGKUANG_AI_MODE) cfg.mode = process.env.LINGKUANG_AI_MODE;
  if (process.env.LINGKUANG_AI_BASE_URL) cfg.baseUrl = process.env.LINGKUANG_AI_BASE_URL;
  if (process.env.LINGKUANG_AI_MODEL) cfg.model = process.env.LINGKUANG_AI_MODEL;
  if (process.env.LINGKUANG_AI_API_KEY) cfg.apiKey = process.env.LINGKUANG_AI_API_KEY;
  return cfg;
}

/* 渲染进程可以随调用带上「当前在用」供应商的配置：供应商档案住在渲染进程的 settings 里
   （settings.json.providers + activeProvider），主进程这边只剩老格式的 settings.json.ai。
   只收白名单字段（不许渲染进程塞任意键改路由），缺项一律落回 aiConfig()。 */
function aiCfgOverride(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (raw.mode === 'ollama' || raw.mode === 'api') out.mode = raw.mode;
  ['baseUrl', 'model', 'apiKey'].forEach((k) => {
    if (typeof raw[k] === 'string' && raw[k]) out[k] = raw[k];
  });
  return Object.keys(out).length ? out : null;
}

/* 统一聊天调用：按 mode 分发到本地 Ollama 或 OpenAI 兼容端点。override = 上面那份白名单配置。 */
async function aiChat(messages, temperature, numPredict, override) {
  const cfg = override ? Object.assign({}, AI_DEFAULTS, override) : aiConfig();
  if (cfg.mode === 'api') {
    if (!cfg.apiKey) throw new Error('API 模式需要配置 API Key（设置 → 模型）');
    const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    let resp;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
        body: JSON.stringify({ model: cfg.model, messages, temperature, max_tokens: numPredict, stream: false })
      });
    } catch (err) { throw new Error('连不上 ' + cfg.baseUrl + '：' + (err && err.message ? err.message : String(err))); }
    if (!resp.ok) throw new Error('api http ' + resp.status + '（' + cfg.baseUrl + '）');
    const data = await resp.json();
    return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  }
  /* 本地 Ollama */
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/api/chat';
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, messages, stream: false, options: { temperature, num_predict: numPredict } })
    });
  } catch (err) { throw new Error('连不上 ' + cfg.baseUrl + '：' + (err && err.message ? err.message : String(err))); }
  if (!resp.ok) throw new Error('ollama http ' + resp.status + '（' + cfg.baseUrl + '）');
  const data = await resp.json();
  return (data.message && data.message.content) || '';
}

const ASSOC_PROMPT = `你是词义联想引擎。给定一个词，生成 5 个与其直接相关的联想词（一级联想，不嵌套链条）。
规则：
1. 每个词都直接由输入词联想而来，词之间互相独立
2. 联想方向多样（物品/场景/人物/意象/象征等不同角度）
3. 词要具体、有画面感，2-4 字中文名词为主，不要抽象形容词
4. 输出格式：每行一个词，不要序号、不要解释

输入词：
`;

ipcMain.handle('ai:associate', async (e, word) => {
  if (!word || typeof word !== 'string') return { ok: false, error: 'empty word' };
  try {
    const text = await aiChat([{ role: 'user', content: ASSOC_PROMPT + word }], 0.7, 300);
    const words = text.split('\n')
      .map(line => line.trim().replace(/^\d+[.．、]\s*/, ''))
      .filter(w => w && w.length >= 2)
      .slice(0, 5);
    return words.length ? { ok: true, words } : { ok: false, error: 'no words parsed' };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

/* ── IPC: write character lib（暂存词导出，写 userData 副本）────── */
ipcMain.handle('lib:save', (e, data) => {
  try {
    const file = LIB_FILE();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    /* 和世界观数据一样先轮换备份。词库此前是完全裸奔的：lib:save 直接覆写，
       写坏或误导出一次就再也找不回来（它是用户在联想图里一点点攒出来的）。 */
    rotateBackups(file);
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ── IPC: batch classify words via local Ollama（暂存词分类）── */
const CLASSIFY_PROMPT = `你是角色设定词库管理员。词库分类如下（分类名：示例）：
发色：黑发｜发型：双马尾｜瞳色：蓝瞳｜肤色：白皮肤｜角：恶魔角｜瞳：三白眼｜耳：兽耳｜尾：猫尾｜翅：羽翼｜其他身体特征：伤疤、獠牙、鳞片｜上衣：衬衫｜下装：短裙｜连体衣：连衣裙｜套装：水手服｜鞋：靴子｜袜：过膝袜｜内衣：文胸｜特殊服装：女仆装、婚纱｜武器：剑、枪｜法器：法杖｜道具：钥匙、怀表、门锁、路灯｜随身物：扇子、钱包｜坐骑：马、龙｜头饰：发箍、王冠｜面饰：面纱｜颈饰：项链｜肩饰：披肩｜臂饰：臂环｜手饰：戒指｜腰饰：腰带｜腿饰：腿环｜脚链：脚铃｜背部装饰：披风｜发饰：发夹｜眼镜：圆框眼镜｜表层性格：开朗、冷淡｜深层性格：腹黑｜癖好：收集癖｜恐惧：恐高｜执念：复仇｜气质：高贵、神秘｜职业：剑士、医生｜种族：人类、精灵｜身份地位：王子、流浪者｜背景经历：孤儿｜秘密：隐藏身份｜目标：征服世界｜能力：飞行、读心｜弱点：怕火｜关系：师徒、宿敌｜主题意象：月亮、锁链、囚牢、铁窗、庭院｜代表色：红色、金色｜名字含义：寓意光明｜服装：哥特风、和风｜食物：苹果｜气味：花香｜体型：娇小｜萌属性：傲娇、天然呆｜声响：噼啪作响、铃声、沙沙（拟声与声音）｜抽象概念：根本、因果、宿命（非实体的抽象名词）｜自然意象：月光、雪花、晚霞（自然景物、气象、时光）

请把下列每个词条归类到其中最合适的 1 个分类。严格规则：
1. 只能从上面分类名里选，禁止发明新分类
2. 词条以某分类名结尾时优先归该类（四角裤→下装）
3. 联想词优先归类：
   - 拟声词/声音（噼啪作响、掌声、歌声、铃声、脚步声、呼啸）→「声响」
   - 抽象的、看不见具体形象的名词（根本、因果、宿命、边界、循环）→「抽象概念」
   - 自然景物/气象/时光（月亮、雪花、晚霞、雾气、寒冷的风、湖泊、水晶）→「自然意象」
   - 其他有画面感但不是具体物品的意象（囚牢、铁窗、庭院、符纸焦痕）→「主题意象」
4. 「其他身体特征」只放身体部位相关词条（伤疤、獠牙、鳞片、触手）；「上衣/下装/连体衣/套装/鞋/袜/内衣/特殊服装/装备/法器/道具/随身物/武器」与一切物品类分类严禁放入抽象词、意象词、声响词或非该类的实体
5. 输出格式：每行一个「词条: 分类」，词条原文照抄，不要序号、不要解释

词条：
`;

ipcMain.handle('ai:classify', async (e, words, cfgOverride) => {
  if (!Array.isArray(words) || !words.length) return { ok: false, error: 'empty words' };
  const list = words.slice(0, 60);
  try {
    const text = await aiChat([{ role: 'user', content: CLASSIFY_PROMPT + list.join('\n') }], 0.1, 2000, aiCfgOverride(cfgOverride));
    const validCats = (CLASSIFY_PROMPT.split('\n')[1].match(/[\u4e00-\u9fff]+(?=：)/g) || [])
      .filter((c) => c !== '分类名');
    const map = {};
    text.split('\n').forEach(line => {
      const m = line.trim().match(/^(.+?)[:：]\s*(.+)$/);
      if (!m) return;
      const w = m[1].trim().replace(/^\d+[.．、]\s*/, '');
      const c = m[2].trim();
      if (words.includes(w) && validCats.includes(c)) map[w] = c;
    });
    return { ok: true, map };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

/* 单实例：第二次启动时关掉旧窗口，重新开一个（避免多窗口叠加）。
   ⚠️ 测试实例（已用 LINGKUANG_TEST_USERDATA 隔离了数据目录）**不参与**这把锁：
   否则它抢不到锁会自杀，而正式实例收到 second-instance 会把用户正在用的窗口销毁重建。 */
const gotLock = process.env.LINGKUANG_TEST_USERDATA ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    BrowserWindow.getAllWindows().forEach(function (w) { w.destroy(); });
    createWindow();
  });
}

app.whenReady().then(() => {
  cleanupStaleVaultFiles();   /* 迁移到「文件夹=格式」后，清理旧的两层重复残留 */
  createWindow();
  /* 手机远端（第一百七十四轮）：起不来（端口被占/防火墙）只影响手机端，不影响灵框本身 */
  try { startRemote(); } catch (e) { /* 见上 */ }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
