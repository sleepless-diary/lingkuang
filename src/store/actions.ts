/** 灵框 · actions（通过 store.update 修改数据——视图不直接碰 data） */
import type { Store } from './store';
import { currentWorld } from './store';
import { uid } from './ids';
import { ensureEntityTypes } from './entities';
import type { Timeline, TimelineNode, Entity, Worldset, WorldData, PropValue, Era, Loop } from './types';

export function addTimeline(store: Store, name: string): string {
  const id = uid('tl');
  store.update((d) => {
    const ws = d.worldsets[store.activeWorld];
    if (!ws) return;
    ws.timelines[id] = { id, name, absOffset: 0, nodes: [], loops: [], storylines: [] };
    ws.order.push(id);
  });
  return id;
}

/** 从某条时间线分叉出一条子线（P3）。
 *  子线**继承**父线在分叉点之前的历史（只读、不复制文件）—— 这是"防时间悖论"的一半：
 *  过去的文件只有一份，子线永远不写父线的文件；真要改，走 `inheritNode` 做节点级 COW。 */
/** 改一条循环的任意字段（面板上的开关都走这里，一次一个 update ⇒ 一个撤销格） */
export function updateLoop(store: Store, tlId: string, loopId: string, patch: Partial<Loop>): void {
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    const L = tl?.loops?.find((x) => x.id === loopId);
    if (!L) return;
    Object.assign(L, patch);
  });
}

export function forkTimeline(store: Store, parentTlId: string, forkNodeId?: string): string {
  const ws = currentWorld(store);
  const parent = ws.timelines[parentTlId];
  if (!parent) return '';
  const taken = new Set(Object.values(ws.timelines).map((t) => String(t.name ?? '').trim()));
  let base = `${parent.name}·分支`;
  let name = `${base}1`;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  const id = uid('tl');
  store.update((d) => {
    const w = d.worldsets[store.activeWorld];
    if (!w) return;
    w.timelines[id] = {
      id, name, absOffset: parent.absOffset ?? 0, nodes: [], loops: [], storylines: [],
      fork: { tlId: parentTlId, tlName: String(parent.name ?? ''), nodeId: forkNodeId, inherit: true, atIteration: 1 },
    };
    w.order.push(id);
  });
  return id;
}

/** 节点级 COW：把父线上某个继承来的节点**复制**成子线自己的（新 id + origin 指回原件）。
 *  父线文件一个字节不动；之后子线改的是这份副本（"被改写的那段退化成快照"）。 */
/** 改"这条分支钉在第几轮"（只影响显示与并列里的角标，不改任何时间/文件）。 */
export function setForkIteration(store: Store, tlId: string, n: number): void {
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (!tl?.fork) return;
    tl.fork.atIteration = Math.max(1, Math.round(n));
  });
}

export function inheritNode(store: Store, tlId: string, parentNodeId: string): string {
  const ws = currentWorld(store);
  const child = ws.timelines[tlId];
  if (!child) return '';
  const fork = child.fork;
  if (!fork) return '';
  const parent = ws.timelines[fork.tlId]
    ?? Object.values(ws.timelines).find((t) => String(t.name ?? '') === String(fork.tlName ?? ''));
  const src = parent?.nodes?.find((n) => n.id === parentNodeId);
  if (!src) return '';
  const id = uid('n');
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (!tl) return;
    tl.nodes.push({ ...src, id, origin: parentNodeId });
  });
  return id;
}

export function addNode(store: Store, tlId: string, node: Partial<TimelineNode>): string {
  const id = uid('n');
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (!tl) return;
    /* 种类（模板）决定这个节点该有哪些字段 ⇒ **建出来的一刻就补齐**（与下面 addEntity 同一套道理）。
       以前只 `...node` 透传：调用方没填的字段就不存在，新节点要等到「下一次 vault 回扫
       → `src/main.ts` 的 `ensureAllFormatFields()`」才长回字段 —— 中间这段时间它在工作台 /
       节点信息面板 / Obsidian 里都是没有模板字段的（用户 2026-09-19：「新建节点没有（得到）字段」）。
       `kind` 也一并落定：缺省与 `ensureAllFormatFields` 的兜底一致（'事件'），
       vault 落盘按它选文件夹，早写晚写都是同一个目录。 */
    const kind = node.kind ?? '事件';
    const properties: Record<string, PropValue> = { ...(node.properties ?? {}) };
    for (const f of d.formats?.[kind]?.fields ?? []) {
      if (properties[f.name] === undefined) {
        properties[f.name] = f.type === 'number' ? 0 : f.type === 'boolean' ? false : f.type === 'list' ? [] : '';
      }
    }
    /* 先展开调用方字段、再补默认值。以前是逐字段白名单，未列出的字段被静默吃掉
       （`desc` 就在其中——node-form 一直传 `desc`，落库时消失，面板永远空着）。 */
    tl.nodes.push({
      ...node,
      id,
      kind,
      title: node.title ?? '新节点',
      year: node.year ?? 0,
      precision: node.precision ?? 'year',
      type: node.type ?? 'world_event',
      doc: node.doc ?? '',
      properties,
    });
  });
  return id;
}

/** 写回节点正文。opts.world 用于「编辑非活动世界的节点」——
    编辑器侧栏会列出所有世界，若一律按 store.activeWorld 解析，点开别的世界的节点
    再编辑会被静默丢弃（`if (n)` 直接 no-op），状态栏却仍显示「已保存 ✓」。 */
export function saveNodeDoc(store: Store, tlId: string, nodeId: string, doc: string, opts?: { undo?: boolean; world?: string; keepRedo?: boolean }) {
  store.update(
    (d) => {
      const n = d.worldsets[opts?.world ?? store.activeWorld]?.timelines[tlId]?.nodes.find((x) => x.id === nodeId);
      if (n) n.doc = doc;
    },
    opts
  );
}

export function addEntity(store: Store, entity: Partial<Entity>): string {
  /* ⚠️ id 必须用 `uid()`：顶栏那个「数量」框能一次建 20 个，循环在同一毫秒里跑完，
     原来的 `'e' + Date.now()` 会让它们**拿到同一个 id** ⇒ `entities[id] = …` 后建的覆盖先建的
     （实测"建 3 个只活下来 2 个"，名字还跳号）。详见 `src/store/ids.ts`。 */
  const id = uid('e');
  store.update((d) => {
    const ws = d.worldsets[store.activeWorld];
    if (!ws) return;
    if (!ws.entities) ws.entities = {};
    /* 类型：传了的且存在就用它，否则取第一个已存在的类型。
       旧写法硬编码 `entity.typeId ?? 'default'` —— 而 'default' 这个类型根本不存在，
       于是新实体挂在一个不存在的类型上、模板永远不生效。 */
    const typeId = entity.typeId && ws.entityTypes?.[entity.typeId]
      ? entity.typeId
      : Object.keys(ws.entityTypes ?? {})[0] ?? 'default';
    /* 建实体就按类型模板补全字段：否则新实体 properties 是空的，属性区一片空，
       用户不知道这个类型该填什么（节点那边的 addNode 也是同样的道理）。 */
    const properties: Record<string, PropValue> = { ...(entity.properties ?? {}) };
    for (const f of ws.entityTypes?.[typeId]?.fields ?? []) {
      if (properties[f.name] === undefined) {
        properties[f.name] = f.type === 'number' ? 0 : f.type === 'boolean' ? false : f.type === 'list' ? [] : '';
      }
    }
    ws.entities[id] = { ...entity, id, typeId, name: entity.name ?? '新实体', doc: entity.doc ?? '', properties };
  });
  return id;
}

/** 删除实体（设定库条目）。与 removeNode 同一个道理：实体也有 vault 的 .md（`_设定/<类型>/`），
 *  只从 store 删不清文件的话，下次重扫会把它从文件里拉回来 —— 所以先把文件移进回收站再删内存。
 *  注意先取出实体对象再 update（update 之后 store 里就没有它了）。 */
export function removeEntity(store: Store, entityId: string): void {
  const e = store.data.worldsets[store.activeWorld]?.entities?.[entityId];
  if (!e) return;
  store.update((d) => {
    const ws = d.worldsets[store.activeWorld];
    if (!ws?.entities) return;
    delete ws.entities[entityId];
  });
  const api = (window as unknown as { lingkuangAPI?: { vaultDeleteEntity?: (ws: string, e: unknown) => Promise<unknown> } }).lingkuangAPI;
  void api?.vaultDeleteEntity?.(store.activeWorld, e)?.catch(() => {});
}

export function addMap(store: Store, name: string): string {
  const id = uid('m');
  store.update((d) => {
    const ws = d.worldsets[store.activeWorld];
    if (!ws) return;
    if (!ws.maps) ws.maps = [];
    ws.maps.push({ id, name, width: 800, height: 500, regions: [], markers: [], paths: [] });
  });
  return id;
}

export function setTimeCursor(store: Store, t: number | null) {
  store.update(
    (d) => {
      const ws = d.worldsets[store.activeWorld];
      if (ws) ws.timeCursor = t;
    },
    /* 指针拖动高频 → 不占撤销格（一次拖动会触发几十次）。但它**仍是持久化的用户改动**
       （时间指针是「这个世界此刻的时间」，不是滚动位置），所以按 store 的新规则
       它会作废重做分支 —— 故意**不**传 keepRedo。 */
    { undo: false }
  );
}

export function getTimeline(store: Store, tlId: string): Timeline | undefined {
  return currentWorld(store).timelines?.[tlId];
}

/* ── 循环（轮回）────────────────────────────────────────────────
   这些写操作必须走 store.update：`timeline()` 返回的是 store.data 里的**活引用**，
   直接改它既不 notify（tab 节点计数停在旧值）、也不进撤销栈，更不会触发落盘
   （main.ts 的防抖写盘挂在 store 通知上）→ 改完直接关窗就丢。 */
export function addLoop(store: Store, tlId: string, loop: { name: string; startId?: string; endId?: string; count?: number }): string {
  const id = uid('lp');
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (!tl) return;
    if (!tl.loops) tl.loops = [];
    tl.loops.push({ id, name: loop.name, startId: loop.startId, endId: loop.endId, count: loop.count ?? 2 });
  });
  return id;
}

export function setLoopCount(store: Store, tlId: string, loopId: string, count: number) {
  store.update((d) => {
    const l = d.worldsets[store.activeWorld]?.timelines[tlId]?.loops?.find((x) => x.id === loopId);
    if (l) l.count = count;
  });
}

export function removeLoop(store: Store, tlId: string, loopId: string) {
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (tl) tl.loops = (tl.loops ?? []).filter((x) => x.id !== loopId);
  });
}

/** 复制节点（带新 id；失败返回 undefined） */
export function copyNode(store: Store, tlId: string, nodeId: string): string | undefined {
  const newId = uid('n');
  let ok = false;
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    const n = tl?.nodes.find((x) => x.id === nodeId);
    if (!tl || !n) return;
    tl.nodes.push({ ...n, id: newId, title: n.title + ' 副本' });
    ok = true;
  });
  return ok ? newId : undefined;
}

/** 删除节点：先从 store 移除，再把 vault 里对应的 .md 移到 vault/.trash/。
 *
 *  为什么动作层要碰 vault：`.md` 是「文件为源」，只从 store 删而文件还在的话，
 *  下次启动扫描会把它读回来 —— 节点复活，用户会以为删除没生效。
 *  这里是唯一的删除入口（时间线右键菜单 + 详情面板「删除」都走它），
 *  放在动作里才不会漏掉某条调用路径。移文件是异步的，失败也不该挡住 UI
 *  （JSON 缓存里已经删掉了，最坏情况是下次启动多一个待删节点）。 */
export function removeNode(store: Store, tlId: string, nodeId: string) {
  const tl = currentWorld(store).timelines?.[tlId];
  const node = tl?.nodes.find((x) => x.id === nodeId);
  const tlName = tl?.name;
  store.update((d) => {
    const t = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (t) t.nodes = t.nodes.filter((x) => x.id !== nodeId);
  });
  const api = (window as unknown as { lingkuangAPI?: { vaultDelete?: (ws: string, tl: string, n: unknown) => Promise<unknown> } }).lingkuangAPI;
  if (api?.vaultDelete && node && tlName) {
    api.vaultDelete(store.activeWorld, tlName, node).catch(() => { /* 文件删除失败不阻断 */ });
  }
}

/* ── 世界观 / 时间线（增删与回收站配套）───────────────────────────────
   为什么这些动作也要碰 vault：`.md` 是「文件为源」。只从 store 删而文件还在，
   下次扫描会把整条时间线 / 整个世界读回来 —— 删除等于没生效。 */

/** 新建世界观。重名自动加序号（避免覆盖已有世界）。 */
export function addWorld(store: Store, name: string): string {
  const base = name.trim() || '新世界';
  let finalName = base;
  let i = 2;
  while (store.data.worldsets[finalName]) finalName = `${base} ${i++}`;
  store.update((d) => {
    /* ⚠️ 必须**顺手把内建实体类型种上**（2026-10-25 首启评审 B3）：
       以前这里只写 `{name,timelines,order,docs}`，而补类型的 `ensureEntityTypes()`
       只在启动时跑一次 ⇒ 新建出来的世界在设定库里一个类型都没有，
       「＋新建实体」点了**静默无效**（`createEntities()` 拿不到 typeId 就 return），
       要重启才好。新手"给世界起个名字"是必经动作，不能死在这儿。 */
    const ws: Worldset = { name: finalName, timelines: {}, order: [], docs: {} };
    ensureEntityTypes(ws);
    d.worldsets[finalName] = ws;
  });
  store.setActiveWorld(finalName);
  /* ⭐ 2026-10-12：**在 vault 里把这个世界的目录建出来**。`src/main.ts` 的 `vaultToWorldData()`
     按扫描结果遍历世界 ⇒ 没有目录的世界下一次回扫就从 store 里消失（紧接着被自动落盘永久写没）。
     与 `removeWorld()` 把目录搬进回收站正好对称（那一步在 `vault:delete-world`）。 */
  const api = (window as unknown as { lingkuangAPI?: { vaultEnsureWorld?: (n: string) => Promise<unknown> } }).lingkuangAPI;
  void api?.vaultEnsureWorld?.(finalName)?.catch(() => { /* 建目录失败不该挡住 UI */ });
  return finalName;
}

/** 改世界观名字（**先把 vault 目录挪过去**，再改 key —— 顺序反了会多出一个"另一个世界"）。 */
export async function renameWorld(store: Store, from: string, to: string): Promise<string | null> {
  const name = to.trim();
  if (!name || name === from) return null;
  let finalName = name;
  for (let i = 2; store.data.worldsets[finalName] && finalName !== from; i++) finalName = `${name} ${i}`;
  const api = (window as unknown as { lingkuangAPI?: { vaultRenameWorld?: (a: string, b: string) => Promise<{ ok: boolean; error?: string }> } }).lingkuangAPI;
  try {
    const r = await api?.vaultRenameWorld?.(from, finalName);
    if (r && r.ok === false) return null;   /* 目录挪不动就**不改名**：否则旧目录会成为另一个世界 */
  } catch { return null; }
  store.update((d) => {
    const ws = d.worldsets[from];
    if (!ws) return;
    delete d.worldsets[from];
    ws.name = finalName;
    d.worldsets[finalName] = ws;
  });
  if (store.activeWorld === from) {
    /* setActiveWorld 会自己 notify；上面那次 update 已经把数据改好了 */
    const ws = store.data.worldsets[finalName];
    if (ws) store.setActiveWorld(finalName);
  }
  return finalName;
}

/** 改时间线名字（同样先挪目录）。 */export async function renameTimeline(store: Store, tlId: string, to: string): Promise<string | null> {
  const ws0 = currentWorld(store);
  const tl = ws0.timelines?.[tlId];
  const name = to.trim();
  if (!tl || !name || name === tl.name) return null;
  let finalName = name;
  const taken = new Set(Object.values(ws0.timelines).filter((t) => t.id !== tlId).map((t) => String(t.name ?? '')));
  for (let i = 2; taken.has(finalName); i++) finalName = `${name} ${i}`;
  const api = (window as unknown as { lingkuangAPI?: { vaultRenameTimeline?: (w: string, a: string, b: string) => Promise<{ ok: boolean; error?: string }> } }).lingkuangAPI;
  try {
    const r = await api?.vaultRenameTimeline?.(store.activeWorld, String(tl.name), finalName);
    if (r && r.ok === false) return null;
  } catch { return null; }
  store.update((d) => {
    const t = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (t) t.name = finalName;
  });
  return finalName;
}

/** 「先看看示例」：种一个**小而完整**的示例世界（1 条主线 9 个事件 + 3 条设定）。
 *
 *  为什么在代码里种、不读 `data/worldbuilding.js`：那个文件是 **旧结构**
 *  （`{id,name,absOffset,nodes}`，localStorage 时代的形状），首启早就不读它了；照着当前
 *  `Worldset` 形状种一份更可靠，也能保证示例里正好是"新手第一天该见到的东西"：
 *  事件按年份排开（一眼看懂时间线）、两条剧情事件（看懂类型）、三条设定（看懂设定库与演变）。
 *
 *  它是**独立的一个世界**（名字带「示例 ·」），不会动用户已有的任何东西 —— 看完右键删掉即可。
 *
 *  ⭐ 2026-11-28 修（用户实测：「点看看示例事件后会创建一个示例世界，但是弹窗会再次出现，
 *  我现在都创建十多个示例事件了」）——两件事一起做：
 *    ① **幂等**：已经有示例世界就切过去，绝不造第二个；
 *    ② **自愈**：切过去的那个世界如果空了（比如文件没写成功、回扫按"文件为源"把它清成了空世界），
 *       就把 1 条主线 + 9 个事件补回去 —— 否则用户看到的还是那张"先看看示例世界"的卡片，
 *       一点又是一份，永远出不来。
 *  另外切完立刻 `lingkuang-force-save` 落一次盘：世界目录是被我们刚 mkdir 出来的，
 *  vault watcher 会立刻回扫一次，"文件为源"那一刻它还什么都没有 —— 抢在回扫前把文件写进去。 */
export function addSampleWorld(store: Store): string {
  const base = '示例 · 白石大陆';
  const existed = Object.keys(store.data.worldsets).find((n) => n === base || n.startsWith(base + ' '));
  if (existed) {
    fillSampleContent(store, existed);
    store.setActiveWorld(existed);
    flushSoon();
    return existed;
  }
  const name = base;
  /* id 只生成一次：`{[sampleTlId()]: sampleTimeline()}` 那种写法里 sampleTimeline()
     内部又调一次 sampleTlId()，键和 tl.id 会不同 —— 之后按 id 找时间线的每一条路都会错开。 */
  const seeded = sampleTimeline();
  store.update((d) => {
    const ws: Worldset = {
      name,
      timelines: { [seeded.id]: seeded },
      order: [],
      docs: {},
      entities: {},
      maps: [{ id: uid('m'), name: '默认地图', width: 900, height: 500, regions: [], markers: [], paths: [] }],
      timeCursor: null,
    };
    ws.order = Object.keys(ws.timelines);
    /* 类型先种内建那 5 个，再把三条示例设定挂进去（不写死类型表，免得以后内建类型改了这里漂移） */
    ensureEntityTypes(ws);
    for (const e of sampleEntities()) ws.entities![e.id] = e;
    d.worldsets[name] = ws;
  });
  store.setActiveWorld(name);
  const api = (window as unknown as { lingkuangAPI?: { vaultEnsureWorld?: (n: string) => Promise<unknown> } }).lingkuangAPI;
  void api?.vaultEnsureWorld?.(name)?.catch(() => { /* 建目录失败不挡 UI */ });
  flushSoon();
  return name;
}

/** 立刻落一次盘（`src/main.ts` 里那个 `lingkuang-force-save` 监听就是干这个的）。 */
function flushSoon(): void {
  window.dispatchEvent(new CustomEvent('lingkuang-force-save'));
}

function sampleTlId(): string {
  /* 固定 id：自愈时重造时间线也不会和别的世界撞（世界内唯一即可；vault 里按名字写目录） */
  return uid('tl');
}

function sampleTimeline(): Timeline {
  return { id: sampleTlId(), name: '主线', absOffset: 0, nodes: sampleNodes(), loops: [], storylines: [] };
}

/** 示例世界空了就把时间线补回去（幂等：已经有节点就不动）。 */
function fillSampleContent(store: Store, name: string): void {
  const ws = store.data.worldsets[name];
  if (!ws) return;
  const hasNodes = Object.values(ws.timelines ?? {}).some((t) => (t.nodes ?? []).length > 0);
  if (hasNodes) return;
  store.update((d) => {
    const w = d.worldsets[name];
    if (!w) return;
    const tl = sampleTimeline();
    w.timelines[tl.id] = tl;
    w.order = [...(w.order ?? []).filter((id) => w.timelines[id]), tl.id];
  });
}

function sampleNodes(): TimelineNode[] {
  const mk = (
    year: number, title: string, type: TimelineNode['type'], desc: string, doc: string, kind = '事件'
  ): TimelineNode => ({ id: uid('n'), title, year, precision: 'year', type, kind, desc, doc, tag: '', people: [], places: [], properties: {} });
  return [
    mk(-800, '上古之门开启', 'world_event', '传说中连通异界的门扉首次开启，秩序与混乱自此交织。', '#事件：\n门不是被谁造出来的，它一直开着。\n'),
    mk(-312, '裂蹄时代', 'world_event', '大陆裂变，诸城邦并起，史称裂蹄时代。', '#事件：\n地动之后，山脊裂成七段，后来每条商道都从裂缝上过。\n'),
    mk(0, '王城奠基', 'world_event', '第一座王城落成，白石纪年由此开始。', '#事件：\n纪年的零点不是巧合 —— 奠基那天，门第一次安静了整整一夜。\n'),
    mk(426, '艾琳出生', 'story_event', '后来的「雾中旅人」出生在白石城外的盐村。', '#事件：\n她出生那天海上有雾，村里人说这孩子会认得路。\n'),
    mk(612, '黑潮之战', 'world_event', '来自海上的黑潮淹没沿岸三城，历时九年方退。', '#事件：\n退潮之后，沙滩上留下一排没被冲走的灯。\n'),
    mk(980, '三界分立', 'world_event', '天、地、上三界正式分离，通界之法失传。', '#事件：\n从那以后，过界要等雾。\n'),
    mk(1204, '雾中醒来', 'story_event', '艾琳在无名海岸醒来，记得的只有一盏灯。', '#事件：\n她不记得自己走了多远，只记得灯还亮着。\n'),
    mk(1450, '静默期', 'world_event', '近两百年的「静默期」，很少有重大事件被记录。', '#事件：\n不是没发生，是没人写下来。\n'),
    mk(1600, '无名之海', 'world_event', '第一批航海图绘出无名之海，故事从这里开始。', '#事件：\n你正在写的这一页，就从这里开始。\n'),
  ];
}

function sampleEntities(): Entity[] {
  return [
    {
      id: uid('e'), typeId: '角色', name: '艾琳',
      properties: { 性别: '女', 种族: '人类', 年龄: '不详', 发色: '灰白', 瞳色: '浅琥珀', 身高: 168, 外貌: '总像刚从雾里走出来，头发上还带着水汽。', 性格: '话少，记得路。', 能力: '在雾里认方向；认得每一种灯。', 所属: '无', 别名: [] },
      doc: '## 她是谁\n\n盐村出生，黑潮之后离岸，是三界分立以来第一个从无名之海走回来的人。\n\n## 你可用的钩子\n\n她记得一盏灯 —— 灯在谁手里，是下一个故事的问题。\n',
    },
    {
      id: uid('e'), typeId: '地点', name: '王城',
      properties: { 所属区域: '白石大陆中部', 规模: '都会', 气候: '温带湿润', 描述: '第一座王城，建在裂缝交汇处。', 别名: ['白石城'] },
      doc: '## 一眼看\n\n城是沿着裂缝长出来的，所以它没有正门 —— 七个城口朝着七条商道。\n',
    },
    {
      id: uid('e'), typeId: '物品', name: '雾灯',
      properties: { 种类: '遗物', 持有者: '艾琳', 能力: '在雾里指明方向，代价是带着它的人会忘记来路。', 说明: '黑潮之战的遗留物，世上不止一盏。' },
      doc: '## 它为何重要\n\n灯不是道具，是代价：用一次，忘一段路。\n',
    },
  ];
}

/** 删除整条时间线：store 移除 + vault 对应目录移进回收站（可恢复）。
 *  删的是当前时间线时切到剩下的第一条，否则 activeTimeline 悬空、沙盘空白。 */export function removeTimeline(store: Store, tlId: string): void {
  const ws0 = currentWorld(store);
  const tlName = ws0.timelines?.[tlId]?.name;
  const wsName = store.activeWorld;
  const rest = (ws0.order ?? []).filter((id) => id !== tlId && ws0.timelines[id]);
  store.update((d) => {
    const ws = d.worldsets[wsName];
    if (!ws) return;
    delete ws.timelines[tlId];
    ws.order = (ws.order ?? []).filter((x) => x !== tlId);
  });
  if (store.activeTimeline === tlId && rest[0]) store.setActiveTimeline(rest[0]);
  const api = (window as unknown as { lingkuangAPI?: { vaultDeleteTimeline?: (ws: string, tl: string) => Promise<unknown> } }).lingkuangAPI;
  if (api?.vaultDeleteTimeline && tlName) api.vaultDeleteTimeline(wsName, tlName).catch(() => { /* 文件移动失败不阻断 UI */ });
}

/** 删除整个世界观：store 移除 + vault 目录移进回收站（可恢复）。
 *  删的是当前世界时切到剩下的第一个；一个都不剩就补一个空世界 ——
 *  否则 activeWorld 悬空，且灵框内没有别的「新建世界」入口，会走进死路。 */
export function removeWorld(store: Store, wsName: string): void {
  const rest = Object.keys(store.data.worldsets).filter((n) => n !== wsName);
  store.update((d) => { delete d.worldsets[wsName]; });
  if (store.activeWorld === wsName) {
    if (rest.length) store.setActiveWorld(rest[0]);
    else addWorld(store, '新世界');
  }
  const api = (window as unknown as { lingkuangAPI?: { vaultDeleteWorld?: (ws: string) => Promise<unknown> } }).lingkuangAPI;
  if (api?.vaultDeleteWorld) api.vaultDeleteWorld(wsName).catch(() => { /* 文件移动失败不阻断 UI */ });
}

/** vault 里的时间线是**按名字**分目录，而 store 里 timelines 是**按 id** 索引 —— 恢复时要对回名字。 */
function ensureTimelineByName(ws: Worldset, name: string): Timeline {
  const found = Object.values(ws.timelines ?? {}).find((t) => t.name === name);
  if (found) return found;
  const id = uid('tl');
  const tl: Timeline = { id, name, absOffset: 0, nodes: [], loops: [], storylines: [] };
  ws.timelines[id] = tl;
  ws.order = ws.order ?? [];
  if (!ws.order.includes(id)) ws.order.push(id);
  return tl;
}

/** 主进程 `vault:trash-restore` 的返回值（见 main.js 同名 handler） */
export interface TrashRestored {
  relPath: string;
  kind: string;
  world?: string;
  timeline?: string;
  node?: TimelineNode | null;
  nodes?: TimelineNode[];
  timelines?: Record<string, TimelineNode[]>;
  /** 实体恢复用（kind === 'entity'）：type = 类型 id，entity = 从 .md 解析出来的实体 */
  type?: string;
  entity?: Entity | null;
}

/** 把回收站恢复出来的数据插回 store。
 *  只把文件移回 vault 是不够的：界面要等下次扫描才看得到，用户会以为恢复失败。
 *  按 id 幂等（vault 文件监听可能同时触发一次全量重扫，重复插入不会产生副本）。
 *  用 `{ undo: false }`：恢复是「找回已有文件」，不该占用撤销格。 */
export function applyTrashRestore(store: Store, restored: TrashRestored[]): { nodes: number; timelines: number; worlds: number } {
  let nNodes = 0;
  let nTls = 0;
  let nWs = 0;
  store.update((d) => {
    for (const r of restored) {
      if (r.kind === 'entity' && r.world && r.entity) {
        /* 实体恢复：文件已由 main.js 移回 `_设定/<类型>/`，这里只把它插回 store */
        const ws = d.worldsets[r.world];
        if (!ws) continue;
        if (!ws.entities) ws.entities = {};
        if (!ws.entities[r.entity.id]) {
          /* .md 里存的是 `type:`（文件夹/类型 id），不是 `typeId:` —— 归一成 store 用的 typeId */
          const et = (r.entity as Entity & { type?: string }).type;
          ws.entities[r.entity.id] = { ...r.entity, typeId: r.type ?? et ?? r.entity.typeId };
          nNodes++;
        }
        continue;
      }
      if (r.kind === 'world' && r.world) {
        if (!d.worldsets[r.world]) {
          d.worldsets[r.world] = { name: r.world, timelines: {}, order: [], docs: {} };
          nWs++;
        }
        const ws = d.worldsets[r.world];
        for (const [tlName, nodes] of Object.entries(r.timelines ?? {})) {
          const tl = ensureTimelineByName(ws, tlName);
          for (const n of nodes) if (!tl.nodes.some((x) => x.id === n.id)) { tl.nodes.push(n); nNodes++; }
        }
      } else if (r.kind === 'timeline' && r.world && r.timeline) {
        if (!d.worldsets[r.world]) { d.worldsets[r.world] = { name: r.world, timelines: {}, order: [], docs: {} }; nWs++; }
        const ws = d.worldsets[r.world];
        const existed = Object.values(ws.timelines ?? {}).some((t) => t.name === r.timeline);
        const tl = ensureTimelineByName(ws, r.timeline);
        if (!existed) nTls++;
        for (const n of r.nodes ?? []) if (!tl.nodes.some((x) => x.id === n.id)) { tl.nodes.push(n); nNodes++; }
      } else if (r.node && r.world && r.timeline) {
        const ws = d.worldsets[r.world];
        if (!ws) continue;
        const tl = ensureTimelineByName(ws, r.timeline);
        if (!tl.nodes.some((x) => x.id === r.node!.id)) { tl.nodes.push(r.node); nNodes++; }
      }
    }
  }, { undo: false });
  return { nodes: nNodes, timelines: nTls, worlds: nWs };
}

/* ── 撤销/重做（带 vault 同步）─────────────────────────────────────
   节点以 vault 的 .md 为**源**（`vaultToWorldData` 拿文件重建节点），而撤销/重做只改内存。
   于是撤销「建节点」后：节点从内存消失、.md 却还在 vault 里 → 下一次 vault 重扫
   （我们自己写盘也会触发 watcher，主进程防抖 400ms）就把它从文件里拉回来。
   实测（真实 Electron + CDP，每 100ms 采样画布节点数）：Ctrl+Z 后序列是
   `[0,1,1,1,…]` —— 节点消失约 100ms 又出现。用户看到的就是「撤销按了没反应」，
   而撤销栈本身完全正常（本轮之前已修的拖动入栈也一并被它掩盖）。
   反向同理：重做让节点回到内存，但它的 .md 已经进了回收站，不补写就又被重扫抹掉。
   所以这里在撤销/重做前后各取一次节点索引：消失的移进回收站、回来的写回 vault。
   只处理「前后差集」里的节点 id —— 外部（Obsidian）新建的文件不在索引里，不会被误删。 */
type NodeRef = { wsName: string; tlName: string; node: TimelineNode };

function indexNodes(data: WorldData): Map<string, NodeRef> {
  const map = new Map<string, NodeRef>();
  for (const [wsName, ws] of Object.entries(data.worldsets ?? {})) {
    for (const tlId of ws.order ?? []) {
      const tl = ws.timelines?.[tlId];
      if (!tl) continue;
      for (const node of tl.nodes ?? []) map.set(`${wsName}\u0000${tl.name}\u0000${node.id}`, { wsName, tlName: tl.name, node });
    }
  }
  return map;
}

type VaultBridge = {
  vaultDelete?: (ws: string, tl: string, n: unknown) => Promise<unknown>;
  vaultWrite?: (ws: string, tl: string, n: unknown) => Promise<unknown>;
};

function syncVaultAfterHistory(store: Store, run: () => void): void {
  const before = indexNodes(store.data);
  run();
  const after = indexNodes(store.data);
  const api = (window as unknown as { lingkuangAPI?: VaultBridge }).lingkuangAPI;
  if (!api) return;
  /* 先移走后补写：时间线改名会让同一个节点在前后索引里键不同，写回要赢过移除 */
  for (const [key, ref] of before) {
    if (after.has(key)) continue;
    void api.vaultDelete?.(ref.wsName, ref.tlName, ref.node)?.catch(() => {});
  }
  for (const [key, ref] of after) {
    if (before.has(key)) continue;
    void api.vaultWrite?.(ref.wsName, ref.tlName, ref.node)?.catch(() => {});
  }
}

/** 撤销（并把 vault 文件同步到撤销后的状态，见上） */
export function undoWithVault(store: Store): void {
  syncVaultAfterHistory(store, () => store.undo());
}

/** 重做（并把 vault 文件同步到重做后的状态，见上） */
export function redoWithVault(store: Store): void {
  syncVaultAfterHistory(store, () => store.redo());
}

/** 整条时间线的纪元列表（色带）。只影响显示，不碰任何节点时间 —— 所以不需要 undo 之外的处理。 */
export function setEras(store: Store, tlId: string, eras: Era[]): void {
  store.update((d) => {
    const tl = d.worldsets[store.activeWorld]?.timelines[tlId];
    if (!tl) return;
    tl.eras = eras;
  });
}
