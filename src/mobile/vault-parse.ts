/** 灵框 · 手机端「从 vault 现算」（离线版第一块，2026-12-07）
 *
 *  为什么要它：手机离线时没有桌面那个派生索引（`index-build.js` 跑在 node 上，要 fs），
 *  所以这里拿**一堆 md 文本**直接算出跟 `/api/state` 同形状的 State —— 上层渲染一行都不用改。
 *
 *  ⚠️ 口径必须跟主进程 `remoteState()`（main.js）和 `index-build.js` 的 `classify()` 对齐：
 *     `世界/_设定/类型/文件.md` = 实体；`世界/其他/…/文件.md` = 时间线节点；
 *     `世界/文件.md`（3 段以内）= 索引笔记，v1 不收。这三条是兼容性契约，改一边就要改另一边。
 *
 *  纯函数，不碰 DOM、不碰 fs —— 这样桌面浏览器用 File System Access API 能测，
 *  以后 Capacitor 换成 Filesystem 读出来的也是同一种 {path, text}，解析逻辑一行不改。
 */

export interface LocalFile {
  /** vault 内的相对路径，正斜杠，例如 `第一世界/_设定/角色/星言.md` */
  path: string;
  text: string;
}

export interface LocalEntry {
  id: string;
  name: string;
  kind: 'node' | 'entity';
  type?: string;
  timeline?: string;
  year?: number;
  text?: string;
  path?: string;
}

export interface LocalState {
  ok: boolean;
  generatedAt: number;
  worlds: { name: string; entries: LocalEntry[] }[];
  theme?: string;
}

/** 这些目录不是内容（跟 index-build.js 的 isSkipDir 对齐） */
const SKIP_DIRS = new Set(['assets', 'node_modules', '_原始', '.trash', '.lingkuang', '.obsidian']);

function isSkip(path: string): boolean {
  const parts = path.split('/');
  if (parts.length < 2) return true;
  for (const p of parts.slice(0, -1)) {
    if (p.startsWith('.') || SKIP_DIRS.has(p)) return true;
  }
  return false;
}

/** 极简 frontmatter：只取顶层 `键: 值`，够用（灵框写出来的格式是固定的） */
function parseFrontmatter(text: string): { fm: Record<string, string>; body: string } {
  const s = text.replace(/^\uFEFF/, '');
  if (!s.startsWith('---')) return { fm: {}, body: s };
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(s);
  if (!m) return { fm: {}, body: s };
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([^:\s][^:]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    fm[kv[1].trim()] = v;
  }
  return { fm, body: s.slice(m[0].length) };
}

function yearOf(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(String(v).replace(/[^\d-]/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

/** 跟 index-build 的 classify() 同一套规则 */
function classify(path: string): { kind: 'node' | 'entity'; world: string; type?: string; timeline?: string } | null {
  const parts = path.split('/');
  if (parts.length < 3) return null;
  const world = parts[0];
  if (parts[1] === '_设定') {
    if (parts.length < 4) return null;
    return { kind: 'entity', world, type: parts[2] };
  }
  return { kind: 'node', world, timeline: parts[1] };
}

/** 一堆 md → State（形状跟 /api/state 一致） */
export function parseVault(files: LocalFile[], theme?: string): LocalState {
  const byWorld = new Map<string, LocalEntry[]>();
  const seen = new Set<string>();

  for (const f of files) {
    if (!f.path.toLowerCase().endsWith('.md')) continue;
    if (isSkip(f.path)) continue;
    const c = classify(f.path);
    if (!c) continue;
    const { fm, body } = parseFrontmatter(f.text);
    const id = (fm.id || '').trim();
    if (!id) continue;                       /* 没有 id 的文件不是灵框条目（索引笔记、别人的笔记） */
    if (seen.has(id)) continue;              /* 同 id 先到先得，跟索引一致 */
    seen.add(id);

    const base = f.path.slice(f.path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    const name = c.kind === 'node'
      ? (fm.title || base)
      : (fm.name || base);

    const e: LocalEntry = {
      id,
      name,
      kind: c.kind,
      type: c.type,
      timeline: c.kind === 'node' ? (c.timeline || fm.timeline || undefined) : undefined,
      year: c.kind === 'node' ? yearOf(fm.year) : undefined,
      text: body.trim(),
      path: f.path,
    };
    const arr = byWorld.get(c.world) ?? [];
    arr.push(e);
    byWorld.set(c.world, arr);
  }

  const worlds = [...byWorld.entries()]
    .map(([name, entries]) => ({ name, entries }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));

  return { ok: true, generatedAt: Date.now(), worlds, theme };
}
