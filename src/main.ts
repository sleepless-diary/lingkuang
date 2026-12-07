/** 灵框 · 入口（Vite） */
import createStore, { emptyData, currentWorld } from './store/store';
import { renderShell } from './ui/shell';
import { disposeCurrentTool } from './tools/registry';
import { undoWithVault, redoWithVault } from './store/actions';
import { ensureEntityTypes, ensureEntityFields, BUILTIN_ENTITY_TYPES } from './store/entities';
import { showShellAlert, removeShellAlert } from './ui/alert';
import { watchActivity } from './ui/agent-activity';
import { restoreSession, watchSession } from './ui/session';
import { loadSettings } from './ui/settings';
import { applyTheme } from './ui/theme';
import { mountRemoteBridge } from './ui/remote-bridge';
/* 颜色/间距/字号的**唯一来源**：先 tokens、后 style.css。
   style.css 只覆盖「几何 + 应用字体 + AE 风小圆角」，不再自己抄一份颜色——
   以前两处各写一份，值漂移出 4 处不一致，且 --danger/--warn/--meta/--space-1/2
   只存在于本文件而没人 import ⇒ 运行时 undefined，静默继承父色。 */
import '../design-system/tokens.css';
import './style.css';

/** JSON 缓存判损信息（主进程 `data:load` 回传）。null = 正常。
 *  `vaultHasData` 由本文件填：vault 里有没有可用的世界，决定横幅说「你的内容还在 .md 里」
 *  还是「界面现在是空的」—— 这两句话对用户的紧迫程度差得远，不能混着说。 */
interface DataCorruptInfo {
  corruptPath: string;
  bytes: number;
  error: string;
  attempts: number;
  vaultHasData: boolean;
}

/** 数据加载：优先 vault(.md 文件为源)；无 vault 则回退 JSON/空数据。
 *  返回 `corrupt` 而不是在内部吞掉失败：JSON 读不出来时主进程已经**暂停写盘**，
 *  用户必须知道这件事（否则他会对着一个空世界继续编辑，以为一切正常）。 */
async function loadData(): Promise<{ data: any; corrupt: DataCorruptInfo | null }> {
  const api = (window as any).lingkuangAPI;
  /* ⓪ 先读 JSON 兜底数据：.md 只承载节点，循环/剧情线/历法/时间指针/世界笔记
     只存在于 JSON 里。下面 vaultToWorldData 要用它回填——不回填的话，
     「vault 为源」每次启动都会把这些字段清空（启用 vault 后建的循环/剧情线活不过一次重启）。 */
  let jsonData: any = null;
  let corrupt: DataCorruptInfo | null = null;
  if (api && api.loadData) {
    try {
      const res = await api.loadData();
      if (res && res.ok && res.data) jsonData = res.data;
      else if (res && res.corrupt) {
        corrupt = {
          corruptPath: res.corruptPath ?? '',
          bytes: res.bytes ?? 0,
          error: res.error ?? '',
          attempts: res.attempts ?? 0,
          vaultHasData: false,
        };
      }
    } catch (e) { /* JSON 读失败就只靠 vault */ }
  }
  /* ① vault 为源：扫描 .md 文件生成 store 数据（节点以文件为准，其余字段从 JSON 回填） */
  if (api && api.vaultScan) {
    try {
      const vres = await api.vaultScan();
      if (vres && vres.ok && vres.worlds) {
        const data = vaultToWorldData(vres.worlds, vres.entities, jsonData);
        if (Object.keys(data.worldsets).length) {
          if (corrupt) corrupt.vaultHasData = true;
          return { data, corrupt };
        }
      }
    } catch (e) { /* vault 失败则回退 */ }
  }
  /* ② 回退 JSON（旧数据/首次） */
  if (jsonData) return { data: jsonData, corrupt };
  return { data: emptyData(), corrupt };
}

/** vault 扫描结果 {世界观:{时间线:[节点]}} → WorldData。
 *  `base` = 现有数据（启动时来自 JSON 缓存，重载时来自 store），用于回填 .md 表达不了的字段：
 *  loops / storylines / calendar / absOffset / docs / timeCursor。
 *  只在「vault 里确实存在这条时间线/这个世界」时回填——vault 里没有的一律不复活，
 *  否则外部删掉整个文件夹后，旧数据会把整批节点一起带回来。 */
/** 数据文件判损 → 壳级横幅。两条出口都必须显式：
 *  「去备份管理恢复」= 抢救（损坏文件原样在原地，副本也在）；
 *  「继续用新数据」= 放弃它（解锁 → 立刻落一次盘把损坏文件换成正常数据，免得下次启动又弹一遍）。
 *  为什么不能只靠主进程那个原生对话框：那个框点掉就没了，此后用户看到的只是一个空世界
 *  或一个旧世界，完全不知道自动落盘已经被停掉、也不知道原文件还躺在原地等他决定。 */
function mountDataCorruptAlert(info: DataCorruptInfo): void {
  const api = (window as any).lingkuangAPI;
  const kb = (info.bytes / 1024).toFixed(1);
  const retried = info.attempts > 1 ? `连读 ${info.attempts} 次都解析失败` : '解析失败';
  showShellAlert({
    id: 'data-corrupt',
    tone: 'danger',
    title: '世界观数据文件读不出来：本次运行已暂停自动保存，原文件原样留在原地',
    body: info.vaultHasData
      ? `worldbuilding.json（${kb} KB）${retried}。节点和实体在 vault 的 .md 里、没受影响；但只存在 JSON 里的东西（循环、剧情线、历法、时间指针）这次读不出来。已隔离副本：${info.corruptPath}`
      : `worldbuilding.json（${kb} KB）${retried}，且 vault 里没有可用的世界，所以界面现在是空的。在你决定之前灵框不会再写这个文件 —— 原文件和副本都还在：${info.corruptPath}`,
    actions: [
      {
        text: '去备份管理恢复',
        primary: true,
        /* 走工具栏按钮而不是直接调 openTool：openTool 要 (id, moduleView, store) 三个参数，
           而工具栏的点击逻辑已经把它们（含「切走时结算上一个工具」）都处理好了，
           复用它比自己再拼一遍可靠。 */
        onClick: () => { (document.querySelector('[data-tool="backup"]') as HTMLElement | null)?.click(); },
      },
      {
        text: '继续用新数据（放弃损坏文件）',
        onClick: async () => {
          await api?.allowDataWrite?.();
          removeShellAlert('data-corrupt');
          /* 解锁后立刻落一次盘：否则损坏文件一直躺到用户下一次编辑才被替换，
             而「下次启动再弹一遍」正是这条链路最烦人的地方。 */
          window.dispatchEvent(new CustomEvent('lingkuang-force-save'));
        },
      },
    ],
  });
}

/** ⭐ 第一百五十三轮：**这个库该怎么读** —— 只在「还没有读法配置」且「探测到候选世界目录」时问一次。
 *
 *  为什么必须问而不是猜：用户的库常有平行的两棵树（`设定/` 是正文、`整理/` 是同一批世界的索引笔记），
 *  两棵都符合"装世界的抽屉"的判据。猜错 = 整个世界读成另一套东西，比多问一句贵得多。
 *
 *  两个出口都写清楚：
 *    · 「按 `设定/` 打开」→ 写 `<vault>/.lingkuang/vault.json`（只写读法，不碰任何笔记）→ 重载；
 *    · 「保持现状」→ 记进 localStorage（按库路径分键），以后不再问同一个库。
 */
async function offerVaultImport(): Promise<void> {
  const api = (window as any).lingkuangAPI;
  if (!api?.appInfo || !api?.setWorldsBase) return;
  let info: any = null;
  try { info = await api.appInfo(); } catch { return; }
  if (!info) return;
  /* 读法**定过**就不再问（`hasReadConfig` = `<vault>/.lingkuang/vault.json` 在不在）：
     用户选过「保持现状」时那是 `worldsBase: ""`，空串是假值 —— 旧判断每次都把它当成"还没定"，
     于是每次启动都问一遍；而这个提示的「按 xxx/ 打开」会把现有世界读成另一种形状。 */
  if (info.hasReadConfig || info.worldsBase) return;
  const cands = Array.isArray(info.worldCandidates) ? info.worldCandidates : [];
  if (!cands.length) return;
  const vault = String(info.vault ?? '');
  const key = `lingkuang-import-asked:${vault}`;
  try { if (localStorage.getItem(key)) return; } catch { /* localStorage 被禁也别挡启动 */ }

  const c = cands[0] as { base: string; children: number; withIndex: number };
  showShellAlert({
    id: 'vault-import',
    tone: 'warn',
    title: `这个库像是按「${c.base}/」分世界的`,
    body: `${c.base}/ 下面有 ${c.children} 个目录像是一个个世界（其中 ${c.withIndex} 个带「时间线.md」）。`
      + '现在灵框是按「顶层目录 = 一个世界」在读的 —— 那样「' + c.base + '」会变成一个世界，'
      + '它下面的目录会变成这个世界的时间线。要按哪种读？'
      + `（选「按这个打开」只会写一个读法文件 ${'.lingkuang/vault.json'}，不动你的任何笔记。）`,
    actions: [
      {
        text: `按「${c.base}/」打开`,
        primary: true,
        onClick: async () => {
          try {
            const r = await api.setWorldsBase(c.base);
            if (!r || !r.ok) return;
            removeShellAlert('vault-import');
            window.location.reload();          /* 读法变了 = 世界的边界变了，整棵数据要重建 */
          } catch { /* 写不进去就维持原样，横幅留在那儿 */ }
        },
      },
      {
        text: '保持现状',
        onClick: () => {
          try { localStorage.setItem(key, '1'); } catch { /* 记不住就下次再问 */ }
          removeShellAlert('vault-import');
        },
      },
    ],
  });
}

/** 把扫描到的实体摊平成 `{ id: Entity }`：**文件为源**（Obsidian 改过的值生效），
 *  但保留 base 里文件没写的字段（用扩展展开就能让它熬过每一次回扫）。文件里没有的实体就是不在了。
 *  ⚠️ `frames`（演变帧）是**例外里的例外**：它以 .md 里的 `#演变：` 段为源，
 *  文件里没有这个段就是"没有帧"（用户在 Obsidian 删掉它应当生效）。
 *  唯一的防线是 main.js 的 `_framesBroken` —— 段在、但 JSON 读不出来时原样带回、不覆盖。 */
function mergeEntities(byType: Record<string, any[]>, baseEntities?: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [typeName, list] of Object.entries(byType ?? {})) {
    for (const e of list ?? []) {
      if (!e || !e.id) continue;
      out[e.id] = { ...(baseEntities?.[e.id] ?? {}), ...e, typeId: e.type ?? typeName };
      if (!Array.isArray(out[e.id].frames)) out[e.id].frames = [];
    }
  }
  return out;
}

function vaultToWorldData(
  worlds: Record<string, Record<string, any[]>>,
  entities: Record<string, Record<string, any[]>> | null | undefined,
  base?: { worldsets?: Record<string, any> } | null,
) {
  const worldsets: Record<string, any> = {};
  for (const [wsName, tls] of Object.entries(worlds || {})) {
    const baseWs = base?.worldsets?.[wsName];
    const timelines: Record<string, any> = {};
    const order: string[] = [];
    for (const [tlName, nodes] of Object.entries(tls || {})) {
      const id = 'tl-' + tlName;
      /* ⚠️ 时间线 id 是**按名字派生**的（tl-<名字>），而分叉出来的线在内存里是 uid 型 id
         （forkTimeline 里 uid('tl')）⇒ 回扫后 id 变了、按 id 找不到 prev，于是 fork/calendar/eras/loops
         全被当成"新时间线"丢掉（实测：分叉一次、外部改个字，分支就变成独立线、父线历史当场消失）。
         所以 id 找不到时**再按名字找**：同一份 base 里的那条就是它。 */
      const prev = baseWs?.timelines?.[id]
        ?? Object.values(baseWs?.timelines ?? {}).find((t) => String((t as { name?: string })?.name ?? '') === String(tlName));
      timelines[id] = {
        id,
        name: tlName,
        absOffset: prev?.absOffset ?? 0,
        nodes,
        loops: Array.isArray(prev?.loops) ? prev.loops : [],
        storylines: Array.isArray(prev?.storylines) ? prev.storylines : [],
        /* 自定义历法只存在 JSON 里，丢了就等于世界观的时间体系被重置 */
        ...(prev?.calendar ? { calendar: prev.calendar } : {}),
        /* 纪元（时间轴下方的色带）同理：只存在 JSON 里，回扫一次就丢的话等于用户白标了一遍 */
        ...(Array.isArray(prev?.eras) && prev.eras.length ? { eras: prev.eras } : {}),
        /* 分支关系（fork）同理：只存在 JSON 里 —— 回扫丢了它，子线就变成"独立线"，
           父线历史当场消失（用户会以为数据没了）。 */
        ...(prev?.fork ? { fork: prev.fork } : {}),
      };
    }
    /* **空时间线必须保留**：vault 里「一条时间线 = 一个目录」，而还没放节点的时间线**没有目录**
       ⇒ 上面那趟按 vault 重建会把它整条丢掉。症状：新建一条时间线，重启（或任何一次 vault 回扫）
       后它从界面上消失；而时间线级的 `absOffset` / `loops` / `storylines` / `calendar` **只有 JSON
       一份**（重建时靠 `prev?.` 从 base 抄回来），所以它的循环与剧情线会一起消失，紧接着被
       `writeAll` 写成永久丢失（实测：播两条时间线、其中一条 0 节点 → 起应用后页签栏只剩一条）。
       判据与上面 `entities` 的例外同构，但**不能**只看「扫不到目录」，否则外部删目录会"删不掉"：
         · base 里该时间线**本身就是 0 节点** ⇒ 纯 JSON 容器，保留；
         · base 里有节点却扫不到目录 ⇒ 用户从外部（Obsidian）删了整个目录 ⇒ 继续按「文件为源」丢掉。 */
    for (const [id, prev] of Object.entries(baseWs?.timelines ?? {}) as [string, any][]) {
      if (timelines[id] || (prev?.nodes?.length ?? 0) > 0) continue;
      timelines[id] = prev;
    }
    /* 页签次序以 base 的 `order` 为准（原来直接用 vault 的 readdir 顺序，重启后次序可能变，
       而保留下来的空时间线也必须留在它原来的位置上）；vault 里新出现的目录（用户在 Obsidian
       新建的）追加在后面，base 里已经删掉的自动落掉。 */
    const ordered = ((baseWs?.order ?? []) as string[]).filter((id) => timelines[id]);
    order.push(...ordered, ...Object.keys(timelines).filter((id) => !ordered.includes(id)));
    /* 先继承 base（JSON 缓存）里的整份世界设定，再用 vault 结果覆写「以 .md 为源」的部分。
       以前只挑 name/timelines/order/docs/timeCursor 重建，把 vault 里**根本不存在**的字段
       全丢了：`maps`（地图的区域/标记/路径）、`entities` / `entityTypes`（实体库）。
       而 vault 是源、外部 Obsidian 每改一次就回扫一次 —— 于是这些数据每次都被清空，
       紧接着又被写回 JSON 变成永久丢失（实测：回扫后 maps 被换成一张新建的空默认地图）。 */
    const mergedEntities = Object.keys(entities?.[wsName] ?? {}).length
      ? mergeEntities(entities![wsName], baseWs?.entities)
      : (baseWs?.entities ?? {});
    /* ⭐ 第一百五十一轮：**导入来的分类目录**（`历史/`、`地理/`…）会给出 `entityTypes` 里没有的类型。
       设定库左树是按 `entityTypes` 列的，缺一个类型 = 那些条目在界面上根本不存在 ——
       所以按实体实际用到的 `typeId` 把类型补齐（字段表为空 =「这个类型还没定义字段」）。
       ⚠️ 补齐之前**先按老规矩播种内建类型**：`ensureEntityTypes` 只要看到 `entityTypes` 非空就不再播种，
       而这里凭空造一个 `{角色, fields: []}` 会把「角色」的字段模板顶掉 —— 症状是设定库里所有角色
       的「发色/性格…」整排消失（真机踩到：vault-merge 的 ★2 直接崩在 `SEL('发色')` 上）。 */
    const entityTypes: Record<string, any> = { ...(baseWs?.entityTypes ?? {}) };
    if (!Object.keys(entityTypes).length) {
      for (const t of BUILTIN_ENTITY_TYPES) entityTypes[t.id] = { id: t.id, name: t.name, fields: t.fields.map((f) => ({ ...f })) };
    }
    /* 导入来的类型：模板 = 这类笔记里实际出现过的字段名（并集），一律按「短文本」。
       为什么要做这一步：设定库字段面板是**按模板**渲染的，模板空 ⇒ 面板只写"这个类型还没有字段"，
       于是用户笔记里 `- 阵营：星之国` 这些字段读进来了却一个都看不见。 */
    const derivedFields = new Map<string, string[]>();
    for (const e of Object.values(mergedEntities) as any[]) {
      const t = e && e.typeId;
      if (!t || entityTypes[t]) continue;
      const keys = derivedFields.get(t) ?? [];
      for (const k of Object.keys(e.properties ?? {})) if (!keys.includes(k)) keys.push(k);
      derivedFields.set(t, keys);
    }
    for (const [t, keys] of derivedFields) {
      entityTypes[t] = { id: t, name: t, fields: keys.map((name) => ({ name, type: 'text' })) };
    }
    worldsets[wsName] = {
      ...baseWs,
      name: wsName,
      timelines,
      order,
      docs: baseWs?.docs ?? {},
      timeCursor: baseWs?.timeCursor ?? null,
      entities: mergedEntities,
      entityTypes,
    };
  }
  return { worldsets };
}

/** 对比重载前后节点字段，检测外部（Obsidian）对属性/描述/正文的增删。灵框自写时 store 与 vault 一致，不会误报。 */
function nodeFieldDiff(oldData: any, newData: any): { id: string; title: string; diffs: string[]; oldDesc?: string }[] {
  const results: { id: string; title: string; diffs: string[]; oldDesc?: string; oldProps?: Record<string, any>; oldFixed?: { year?: number; precision?: string; type?: string } }[] = [];
  /* 索引旧数据节点 by id */
  const oldById: Record<string, any> = {};
  for (const ws of Object.values(oldData.worldsets ?? {}) as any[]) {
    for (const tlId of (ws.order ?? [])) {
      const tl = ws.timelines?.[tlId];
      if (!tl) continue;
      for (const n of tl.nodes ?? []) oldById[n.id] = n;
    }
  }
  for (const ws of Object.values(newData.worldsets ?? {}) as any[]) {
    for (const tlId of (ws.order ?? [])) {
      const tl = ws.timelines?.[tlId];
      if (!tl) continue;
      for (const n of tl.nodes ?? []) {
        const old = oldById[n.id];
        if (!old) continue; /* 新节点不提示 */
        const diffs: string[] = [];
        const oldProps = old.properties ?? {};
        const nProps = n.properties ?? {};
        const oldKeys = new Set(Object.keys(oldProps));
        const newKeys = new Set(Object.keys(nProps));
        for (const k of newKeys) if (!oldKeys.has(k)) diffs.push(`属性「${k}」新增`);
        for (const k of oldKeys) if (!newKeys.has(k)) diffs.push(`属性「${k}」被删除`);
        /* 共同键的值变化（如值被清空/修改）也计入属性变更，便于自动回退 */
        for (const k of oldKeys) {
          if (newKeys.has(k) && JSON.stringify(oldProps[k]) !== JSON.stringify(nProps[k])) {
            diffs.push(nProps[k] === '' || nProps[k] === undefined || nProps[k] === null ? `属性「${k}」值被清空` : `属性「${k}」值被修改`);
          }
        }
        /* 固定字段（year/precision/type/title）被外部删除 → 报告并恢复 */
        const oldFixed: { year?: number; precision?: string; type?: string } = {};
        if (old.year !== undefined && n.year === undefined) { diffs.push('year 字段被删除'); oldFixed.year = old.year; }
        if (old.precision !== undefined && n.precision === undefined) { diffs.push('precision 字段被删除'); oldFixed.precision = old.precision; }
        if (old.type !== undefined && n.type === undefined) { diffs.push('type 字段被删除'); oldFixed.type = old.type; }
        if (old.desc && !n.desc) diffs.push('描述被删除');
        if (old.doc && !n.doc) diffs.push('正文被删除');
        /* #正文： 标签被删但正文内容还在（doc 仍非空）：外部删了标签，易破坏编辑器正文结构 */
        if (old._hasBodyTag && n._hasBodyTag === false) diffs.push('「#正文：」标签被删除');
        const hasPropChange = oldKeys.size !== newKeys.size || [...oldKeys].some((k) => !newKeys.has(k)) || [...newKeys].some((k) => !oldKeys.has(k)) || [...oldKeys].some((k) => newKeys.has(k) && JSON.stringify(oldProps[k]) !== JSON.stringify(nProps[k]));
        const hasFixedChange = Object.keys(oldFixed).length > 0;
        if (diffs.length) results.push({ id: n.id, title: n.title || '', diffs, oldDesc: old.desc && !n.desc ? old.desc : undefined, oldProps: hasPropChange ? old.properties : undefined, oldFixed: hasFixedChange ? oldFixed : undefined });
      }
    }
  }
  return results;
}

/** 自动修复可安全恢复的字段（描述被删/「#正文：」标签被删），写回 store 触发落盘；返回已修复的节点标题列表 */
function autoFixFieldDiffs(store: any, repairable: { id: string; title: string; oldDesc?: string; oldProps?: Record<string, any>; oldFixed?: { year?: number; precision?: string; type?: string }; diffs: string[] }[]): string[] {
  const repaired: string[] = [];
  for (const d of repairable) {
    const bodyLost = d.diffs.some((x) => x.includes('「#正文：」标签被删除'));
    const descLost = d.diffs.some((x) => x.includes('描述被删除'));
    const propLost = d.diffs.some((x) => x.startsWith('属性「'));
    const fixedLost = d.diffs.some((x) => x.includes('字段被删除'));
    if (bodyLost || descLost || propLost || fixedLost) {
      store.update((dd: any) => {
        for (const ws of Object.values(dd.worldsets) as any[]) {
          for (const tlId of (ws.order ?? [])) {
            const tl = ws.timelines?.[tlId];
            const n = (tl?.nodes ?? []).find((x: any) => x.id === d.id);
            if (n) {
              if (bodyLost) n.doc = n.doc ?? ''; /* 触发落盘重写，nodeToMd 补回 #正文： */
              if (descLost && d.oldDesc !== undefined) n.desc = d.oldDesc; /* 写回旧描述，补回 #描述： */
              if (propLost && d.oldProps !== undefined) n.properties = d.oldProps; /* 属性回退成灵框旧状态 */
              if (fixedLost && d.oldFixed) {
                if (d.oldFixed.year !== undefined) n.year = d.oldFixed.year;
                if (d.oldFixed.precision !== undefined) n.precision = d.oldFixed.precision;
                if (d.oldFixed.type !== undefined) n.type = d.oldFixed.type;
              }
              /* 对照 node.kind 格式补全缺失字段（formats 为权威，确保 Obsidian 删的字段补回） */
              const fmt = store.data.formats && store.data.formats[(n as any).kind || '事件'];
              if (fmt && fmt.fields && fmt.fields.length) {
                if (!n.properties) n.properties = {};
                for (const f of fmt.fields) {
                  if (n.properties[f.name] === undefined) {
                    n.properties[f.name] = f.type === 'number' ? 0 : f.type === 'boolean' ? false : f.type === 'list' ? [] : '';
                  }
                }
              }
              return;
            }
          }
        }
      }, { undo: false, keepRedo: true });
      repaired.push(d.title || d.id);
    }
  }
  return repaired;
}

/** 根据内部小数年份推断精度（与 360 天/年制一致：月 1/12、日 1/360、时 1/8640、分 1/518400、秒 1/31104000）。
    仅用于缺失 precision 时补合理默认（月初等 day/month 重合的边界可能不精确，但比一律 year 好）。 */
function inferPrecision(year: any): string {
  if (year === undefined || year === null || Number.isNaN(+year)) return 'year';
  const y = +year;
  const frac = y - Math.floor(y + 1e-9);
  if (frac <= 1e-9) return 'year';
  const m = frac * 12;
  if (Math.abs(m - Math.round(m)) < 1e-6) return 'month';
  const d = frac * 360;
  if (Math.abs(d - Math.round(d)) < 1e-6) return 'day';
  const h = frac * 8640;
  if (Math.abs(h - Math.round(h)) < 1e-6) return 'hour';
  const mi = frac * 518400;
  if (Math.abs(mi - Math.round(mi)) < 1e-6) return 'minute';
  return 'second';
}

/** 对照 node.kind 格式补全缺失字段（formats 为权威；解决 Obsidian 打开前删的属性也补回）。启动 + 外部改动后调用 */
function ensureAllFormatFields(store: any): void {
  let changed = false;
  for (const ws of Object.values(store.data.worldsets) as any[]) {
    for (const tlId of (ws.order ?? [])) {
      const tl = ws.timelines?.[tlId];
      if (!tl) continue;
      for (const n of tl.nodes ?? []) {
        /* 固定字段缺失补默认（precision/type 任何节点都应有；kind 由所在文件夹决定，旧数据缺失归「事件」） */
        if ((n as any).precision === undefined) { (n as any).precision = inferPrecision((n as any).year); changed = true; }
        if ((n as any).type === undefined) { (n as any).type = 'world_event'; changed = true; }
        if ((n as any).kind === undefined) { (n as any).kind = '事件'; changed = true; }
        const fmt = store.data.formats && store.data.formats[(n as any).kind || '事件'];
        if (!fmt || !fmt.fields || !fmt.fields.length) continue;
        /* 格式为唯一权威：删除格式外多余属性（Obsidian 新加的、格式没有的键）；Obsidian 元数据（cssclasses/tags 等）除外 */
        const allowed = new Set(fmt.fields.map((f: any) => f.name));
        const OBSIDIAN_META = new Set(['cssclasses', 'cssclass', 'tags', 'aliases']);
        if (n.properties) {
          for (const k of Object.keys(n.properties)) {
            if (!allowed.has(k) && !OBSIDIAN_META.has(k)) { delete n.properties[k]; changed = true; }
          }
        } else {
          n.properties = {};
        }
        /* 补全格式内缺失字段（值随意，格式字段保留用户填的）。
           'list' 必须补 []：补成 '' 会让编辑器按字符串渲染成一个空文本框。 */
        for (const f of fmt.fields) {
          if (n.properties[f.name] === undefined) {
            n.properties[f.name] = f.type === 'number' ? 0 : f.type === 'boolean' ? false : f.type === 'list' ? [] : '';
            changed = true;
          }
        }
      }
    }
  }
  if (changed) store.update(() => {}, { undo: false, keepRedo: true }); /* 触发落盘，把补全字段写回 vault */
}

/** 实体侧：世界还没有实体类型就播种内建类型（角色/地点/物品/组织/种族），
 *  再按类型模板给每个实体补全字段。与 `ensureAllFormatFields` 同一套约定（模板是唯一权威）。
 *  ⚠️ 类型只**播种一次**，之后以数据为准 —— 不做读取端兜底合并，否则会重演
 *  「内建种类在面板里删掉、下次读又冒出来」（`main.js` 的 loadFormatsRaw 踩过）。 */
function ensureEntityLayer(store: any): void {
  let changed = false;
  for (const ws of Object.values(store.data.worldsets) as any[]) {
    if (ensureEntityTypes(ws)) changed = true;
    if (ensureEntityFields(ws)) changed = true;
  }
  if (changed) store.update(() => {}, { undo: false, keepRedo: true });
}

async function main() {
  const { data, corrupt } = await loadData();
  const store = createStore(data);
  /* 加载格式定义（kind → 应填字段集合）进 store.formats */
  try {
    const api0 = (window as any).lingkuangAPI;
    if (api0?.loadFormats) {
      const fr = await api0.loadFormats();
      if (fr && fr.ok && fr.data) {
        store.update((d) => { d.formats = fr.data; }, { undo: false, keepRedo: true });
      }
    }
  } catch (e) { /* 格式加载失败不影响启动 */ }
  /* 自动落盘：任何 store 变化 → 防抖 400ms → 写 vault(.md 为源) + JSON 缓存 */
  let saveTimer: number | undefined;
  let suppressWrite = false;   /* 外部 vault 改动重载时设为 true，避免写回造成循环 */
  let pendingWrite = false;    /* 有改动还没落盘（退出前要同步补写） */
  /* 备份恢复中：恢复会替换磁盘上的数据文件，但内存 store 仍是旧数据。
     期间必须同时禁掉「自动落盘」和「退出 flush」，否则任何一次写回都会把恢复结果盖掉。
     「备份管理」面板在调用 backupRestore 前派发 lingkuang-restore-start。 */
  let restoreInProgress = false;
  window.addEventListener('lingkuang-restore-start', () => { restoreInProgress = true; suppressWrite = true; });
  window.addEventListener('lingkuang-restore-end', () => { restoreInProgress = false; suppressWrite = false; });
  /* 「结构体管理」面板改了模板 → 重新对照模板给所有节点补空值 / 清掉模板外的字段，
     并顺带触发落盘把结果写回 vault。ensureAllFormatFields 定义在本文件（模板的权威执行点），
     所以由这里监听，而不是让面板自己去改节点数据。 */
  window.addEventListener('lingkuang-formats-changed', () => {
    try { ensureAllFormatFields(store); ensureEntityLayer(store); } catch (e) { console.error('[lingkuang] 模板变更后补全失败：', e); }
  });
  /** 把所有世界的实体写成 vault 的 .md（`<世界>/_设定/<类型名>/<名字>.md`），Obsidian 才能看/改。
   *  ⚠️ 目录名要用**类型名**而不是类型 id：老数据里 `typeId` 恰好等于中文名（「角色」「地点」），
   *  所以传 id 一直没出事；一旦出现 `et_1` 这种机器 id（「结构体管理」的类别整理就会造），
   *  vault 里就会多出一堆 `et_1/`、`et_2/` 文件夹。
   *  ⚠️ 循环必须在**世界循环之外**（不能塞进上面写节点的那个循环里）：否则每个世界都会把
   *  全世界的实体各写一遍 —— W 个世界 = W² 次 IPC 写盘 + W² 轮 vault 监听回调，多世界时明显卡。 */
  async function writeAllEntities(): Promise<void> {
    const api = (window as any).lingkuangAPI;
    if (!api?.vaultWriteEntity) return;
    for (const [wsName, ws] of Object.entries(store.data.worldsets)) {
      for (const e of Object.values((ws.entities ?? {}))) {
        const typeName = String((ws.entityTypes ?? {})[String((e as any).typeId)]?.name ?? (e as any).typeId);
        try { await api.vaultWriteEntity(wsName, typeName, e); } catch (err) { /* 单实体失败忽略 */ }
      }
    }
  }
  async function writeAll(): Promise<void> {
    const api = (window as any).lingkuangAPI;
    if (!api) return;
    pendingWrite = false;   /* 置前：期间再有改动，订阅会重新置 true 并重新排程 */
    /* ① 写 vault：遍历所有节点 → 各自 .md 文件 */
    if (api.vaultWrite) {
      for (const [wsName, ws] of Object.entries(store.data.worldsets)) {
        for (const tlId of (ws.order ?? [])) {
          const tl = ws.timelines[tlId];
          if (!tl) continue;
          for (const node of tl.nodes) {
            try { await api.vaultWrite(wsName, tl.name, node); } catch (e) { /* 单节点失败忽略 */ }
          }
        }
      }
    }
    await writeAllEntities();
    /* ② 写 JSON 缓存（保留旧流程，作备份；formats 由独立 formats.json 管，不写进这里） */
    if (api.saveData) { const { formats: _fmt, ...rest } = store.data; api.saveData(rest); }
  }
  store.subscribe(() => {
    if (suppressWrite) return;
    pendingWrite = true;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { void writeAll(); }, 400);
  });
  /* 手动落一次盘：目前只有「判损横幅 → 继续用新数据」用（解锁后立刻把损坏文件换成正常数据） */
  window.addEventListener('lingkuang-force-save', () => { void writeAll(); });
  /* 退出前落盘：先让当前工具把未提交的编辑交给 store（编辑器只在 tiptap blur 时提交，
     光标还在正文里就关窗口的话，那些字连 store 都没进），再同步写盘。 */
  window.addEventListener('beforeunload', () => {
    /* 备份恢复中：文件刚被换成备份内容，内存里还是旧数据。
       此时绝不能 flush——否则退出补写会用旧数据把恢复结果盖掉。 */
    if (restoreInProgress) return;
    try { disposeCurrentTool(); } catch (e) { /* 清理失败不挡退出 */ }
    if (!pendingWrite) return;
    window.clearTimeout(saveTimer);
    const api = (window as any).lingkuangAPI;
    if (!api?.flushSync) return;
    const nodes: { wsName: string; tlName: string; node: unknown }[] = [];
    for (const [wsName, ws] of Object.entries(store.data.worldsets)) {
      for (const tlId of (ws.order ?? [])) {
        const tl = ws.timelines[tlId];
        if (!tl) continue;
        for (const node of tl.nodes) nodes.push({ wsName, tlName: tl.name, node });
      }
    }
    /* 实体也要同步落盘（未失焦的正文在 doc-editor 的 flush 里已交给 store） */
    const entities: { wsName: string; typeName: string; entity: unknown }[] = [];
    for (const [wsName, ws] of Object.entries(store.data.worldsets)) {
      for (const e of Object.values((ws.entities ?? {}))) {
        const typeName = String((ws.entityTypes ?? {})[String((e as any).typeId)]?.name ?? (e as any).typeId);
        entities.push({ wsName, typeName, entity: e });
      }
    }
    const { formats: _fmt, ...rest } = store.data;
    try { api.flushSync({ data: rest, nodes, entities }); pendingWrite = false; } catch (e) { /* 下一次启动还有 JSON 备份 */ }
  });
  /* 在落盘订阅注册后才补全，确保 store.update 能触发落盘写回 .md（type/precision/kind + 格式字段） */
  ensureAllFormatFields(store);
  ensureEntityLayer(store);
  /* ⭐ 2026-10-25 首启评审 B4：**保证每个世界在 vault 里都有目录**。
     `loadData()` 是「vault 扫到任意世界就整体替换 JSON 世界」，而首启那个默认世界
     从来没写过东西 ⇒ vault 里没有它的目录 ⇒ 用户建了第二个世界后重启，第一个世界**凭空消失**
     （实测：`新世界` 建完 `新世界 2` 后重启，只剩后者）。新手的第一反应是"这软件会丢数据"。
     这里逐个 mkdir（`vault:ensure-world` 是幂等的），下一次扫描就能把它扫回来。
     必须在 `vaultWatch()` 之前做，否则我们自己的 mkdir 会被监听当成「外部改动」触发一轮回扫。 */
  const apiDirs = (window as any).lingkuangAPI;
  if (apiDirs?.vaultEnsureWorld) {
    for (const name of Object.keys(store.data.worldsets)) {
      try { await apiDirs.vaultEnsureWorld(name); } catch (e) { /* 建目录失败不挡启动 */ }
    }
  }
  /* 助手要读的「他最近做过的事」（操作流水）：差分式记在内存里 + 防抖落盘。
     必须挂在上面两条**之后** —— 它们在补全格式字段时也会 store.update，早挂就会把
     启动归一化写盘记成创作者的操作，助手一开口就以为他刚动过一堆东西。 */
  watchActivity(store);
  const host = document.getElementById('app')!;
  /* 外观主题（2026-10-24）：在第一次绘制之前挂到 <html> 上，避免启动时先闪一眼默认色再跳主题。
     `theme.ts` 只写 data-theme，颜色仍然全部来自 tokens.css。 */
  applyTheme(loadSettings().theme);
  renderShell(store, host);
  /* 回到上次关闭时的样子（上次的世界 / 时间线 / 工具，见 `src/ui/session.ts`）。
     位置很讲究：**必须在 `renderShell()` 之后**（工具栏按钮那时才存在，恢复"上次打开的工具"
     要靠点它）、**必须在 `watchSession()` 之前**（否则启动时的默认世界/时间线会先把存档盖掉）。 */
  restoreSession(store);
  watchSession(store);
  /* 手机远端（第一百七十四轮）：把「手机说的那一句」接到同一个助手 / 同一格会话上。
     挂在这里而不是更早：runTurn 要用 store，而 store 到这一步才是最终那份。 */
  mountRemoteBridge(store);
  /* 判损横幅必须挂在壳渲染之后（宿主 #lk-alerts 在那之前不存在）。
     放在这里而不是 loadData 里：横幅要说的话取决于「vault 有没有兜住」，
     而那要等 vault 扫描完才知道。 */
  if (corrupt) mountDataCorruptAlert(corrupt);
  /* ⭐ 第一百五十三轮：**库的读法提示**。别人的库常是两层（`设定/第一世界/{时间线.md, 历史/…}`），
     而默认读法是「顶层目录 = 一个世界」⇒ `设定` 成了世界、`第一世界` 成了它下面的一条时间线。
     这里只在「没有读法配置」且「探测到候选」时问一次；选完写 `<vault>/.lingkuang/vault.json` 再重载。
     不自动套用：用户的库常常有平行的两棵树（`设定/` 是正文、`整理/` 是索引笔记），只有作者知道选哪棵。 */
  void offerVaultImport();

  /* 启动时补写一遍实体（**只写实体、不写节点**）：writeAll 只在「store 有改动」时才触发，
     于是升级前就存在的 JSON-only 实体要等用户碰它一下才会变成文件 —— 而这条链路的目的
     正是「实体在 Obsidian 里看得到」，首次启动就该看得到。
     不写节点是有意的：节点 .md 可能是手写/手工排版的，每次启动回写会把它们整体归一化一遍。
     放在 vaultWatch() 之前，免得我们自己的写盘刚布下 watcher 就被它当成「外部改动」。 */
  void writeAllEntities();

  /* 同步刷新：监听外部 Obsidian 改 vault .md → 重新 scan → 替换 store（文件为源，不写回） */
  const api = (window as any).lingkuangAPI;
  /* 监听失败要说出来：`ok:false` 不是 reject，`.catch()` 接不住 ——
     曾经 vault 目录还没建时它静默失败，结果整个会话外部改 .md 都不回扫（见 main.js 的 vault:watch）。 */
  if (api?.vaultWatch) api.vaultWatch().then((r: any) => {
    if (r && r.ok === false) console.warn('[lingkuang] vault 监听未启动，外部改 .md 不会自动回扫：', r.error);
  }).catch(() => {});
  if (api?.onVaultChanged) {
    api.onVaultChanged(async () => {
      try {
        /* vault 是源，但内存里还可能有没落盘的改动（自动落盘有 400ms 防抖，写一整个
           世界的 .md 也要时间）。直接拿磁盘快照整片替换会把它们抹掉——先把待写内容
           推进 vault 让源追上内存，再重载。 */
        for (let i = 0; i < 3 && pendingWrite; i++) await writeAll();
        if (pendingWrite) return; /* 仍在写（正在连续输入）→ 放弃这轮，下个变化事件再来 */
        const vres = await api.vaultScan();
        /* ★ 扫描期间内存里又发生了改动 → 本轮结果已过时，直接放弃（下个变化事件会再来一轮）。
           不挡的话会用磁盘上的**旧内容**把刚做的改动盖回去 —— 实测：在「结构体管理」里删掉一个
           模板字段（内存里已清掉值）时，若恰好有一次重扫在飞，扫描结果会把那个值「复活」。
           这类「改动落在扫描窗口内就被回滚」对任何编辑都成立，不只是删字段。 */
        if (pendingWrite) return;
        if (vres && vres.ok && vres.worlds) {
          /* 以当前 store 为 base：外部改 .md 只该覆盖节点，不能顺手清空循环/剧情线/历法 */
          const newData = vaultToWorldData(vres.worlds, vres.entities, store.data);
        /* 回扫会把时间线 id 按名字重建成 `tl-<名字>` ⇒ 刚分叉出来的线（uid 型 id）在这一刻"消失"，
           游标就跳到第一条线上（用户只是外部改了个字，视角却被拽回主线）。
           先记下**名字**，回扫后再按名字找回来。 */
        const prevWorldTlName = store.activeTimeline
          ? String(currentWorld(store).timelines?.[store.activeTimeline]?.name ?? '')
          : '';
          /* 检测外部对节点字段的增删（属性/描述/正文），对比重载前的 store 与扫描结果 */
          const diffs = nodeFieldDiff(store.data, newData);
          suppressWrite = true;
          /* 从源同步不是用户编辑：不占撤销格。否则每次外部改动都会压进一个
             「看起来什么都没变」的整库快照，Ctrl+Z 就被这些空转快照吃掉了。 */
          try {
            /* 从源同步不是用户编辑：既不占撤销格，也不能作废重做分支 ——
               否则撤销/重做自己触发的 vault 写盘会在 400ms 后把重做栈清掉，
               「重做」就永远按不出来。 */
            store.update((d) => { d.worldsets = newData.worldsets; }, { undo: false, keepRedo: true });
            /* ⭐ 第八十九轮：这一句是**整份替换** worldsets，而 `update()` 按规矩不碰游标
               （`src/store/store.ts:20-24`）。刚建好、还没有目录的空时间线在重建里可能落不到，
               游标于是悬空 —— 沙盘与工作台各有兜底看不出来，但灵框助手那几条时间线动作是
               **直取** `store.activeTimeline` 的：真机实测（用户搬库）它因此报「当前没有打开
               的时间线（这个世界连一条时间线都还没有）」，然后**又建了一条同名「主线」**。
               回扫之后立刻把游标落回仍然存在的项上。 */
            store.reseatSelection();
            if (prevWorldTlName) {
              const ws = currentWorld(store);
              const same = Object.values(ws.timelines ?? {}).find((t) => String(t.name ?? '') === prevWorldTlName);
              if (same && store.activeTimeline !== same.id) store.setActiveTimeline(same.id);
            }
          } finally {
            /* 必须 finally：store.update 先改数据、后通知，任何订阅者抛异常都会穿出来；
               漏掉这一句 suppressWrite 就永久卡在 true → 此后**整个会话不再自动落盘**（静默丢数据）。 */
            suppressWrite = false;
          }
          /* 自动修复可安全恢复的字段（描述/正文标签/属性被增删），其余仍提示 */
          const repairable = diffs.filter((d: any) => d.diffs.some((x: string) => x.includes('「#正文：」标签被删除') || x.includes('描述被删除') || x.startsWith('属性「') || x.includes('字段被删除')));
          const residual = diffs.filter((d: any) => !repairable.includes(d));
          const repaired = autoFixFieldDiffs(store, repairable);
          ensureAllFormatFields(store);
          if (repaired.length) window.dispatchEvent(new CustomEvent('lingkuang-vault-auto-fixed', { detail: repaired }));
          if (residual.length) window.dispatchEvent(new CustomEvent('lingkuang-vault-field-changed', { detail: residual }));
        }
      } catch (e) { /* ignore */ }
    });
  }

  /* 撤销/重做快捷键（避开输入框焦点） */
  window.addEventListener('keydown', (e) => {
    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redoWithVault(store);
      else undoWithVault(store);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redoWithVault(store);
    }
  });
}

main();
