/** 灵框 · 改了什么（第一百七十八轮，2026-12-07）
 *
 *  手机上让 AI 改东西，最要紧的不是它说"好了"，而是**改到哪儿了**。
 *  这一层只做一件事：把改之前 / 改之后的 `worldsets` 摆在一起，说清楚增删改了哪些条目。
 *  纯函数、不碰 store、不碰 DOM —— 守卫和两端都能用。
 *
 *  ⚠️ 判"改过"用 JSON 相等就够：条目都是小对象（正文几百字），几百条的库一次比对也就毫秒级。
 *    别为这个上深比较库。
 */

export type ChangeKind = 'world' | 'timeline' | 'node' | 'entity' | 'map';
export type ChangeAction = 'added' | 'removed' | 'edited';

export interface Change {
  kind: ChangeKind;
  action: ChangeAction;
  name: string;
  world: string;
  /** 条目 id（实体 / 节点 / 地图）与节点所属时间线 —— 撤回时要按它反向操作 */
  id?: string;
  tlId?: string;
  detail?: string;
}

interface AnyRec { [k: string]: any }

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
};

const label = (kind: ChangeKind): string => ({
  world: '世界', timeline: '时间线', node: '事件', entity: '设定', map: '地图',
}[kind]);

export function changeLabel(c: Change): string {
  const act = c.action === 'added' ? '新建' : c.action === 'removed' ? '删除' : '修改';
  return `${act}${label(c.kind)}「${c.name}」`;
}

/** 对比两份 `worldsets`（`{ 世界名: { timelines, entities, maps } }`） */
export function diffWorldsets(before: AnyRec | null | undefined, after: AnyRec | null | undefined): Change[] {
  const b = before || {};
  const a = after || {};
  const out: Change[] = [];

  for (const w of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (!b[w] && a[w]) { out.push({ kind: 'world', action: 'added', name: w, world: w }); continue; }
    if (b[w] && !a[w]) { out.push({ kind: 'world', action: 'removed', name: w, world: w }); continue; }
    const bw = b[w] as AnyRec;
    const aw = a[w] as AnyRec;

    /* 时间线：新建 / 删除 / 改名 */
    const bt = bw.timelines || {};
    const at = aw.timelines || {};
    for (const id of new Set([...Object.keys(bt), ...Object.keys(at)])) {
      if (!bt[id] && at[id]) { out.push({ kind: 'timeline', action: 'added', name: at[id].name || id, world: w }); continue; }
      if (bt[id] && !at[id]) { out.push({ kind: 'timeline', action: 'removed', name: bt[id].name || id, world: w }); continue; }
      if (String(bt[id].name ?? '') !== String(at[id].name ?? '')) {
        out.push({ kind: 'timeline', action: 'edited', name: at[id].name || id, world: w, detail: `改名为「${at[id].name}」` });
      }
      /* 节点 */
      const bn = new Map<string, AnyRec>((bt[id].nodes || []).map((n: AnyRec) => [n.id, n]));
      const an = new Map<string, AnyRec>((at[id].nodes || []).map((n: AnyRec) => [n.id, n]));
      for (const nid of new Set([...bn.keys(), ...an.keys()])) {
        const x = bn.get(nid);
        const y = an.get(nid);
        if (!x && y) { out.push({ kind: 'node', action: 'added', name: y.title || y.id, world: w, id: nid, tlId: id }); continue; }
        if (x && !y) { out.push({ kind: 'node', action: 'removed', name: x.title || x.id, world: w, id: nid, tlId: id }); continue; }
        if (x && y && !same(x, y)) {
          const bits: string[] = [];
          if (String(x.title ?? '') !== String(y.title ?? '')) bits.push('标题');
          if (String(x.doc ?? '') !== String(y.doc ?? '')) bits.push('正文');
          if (Number(x.year ?? NaN) !== Number(y.year ?? NaN)) bits.push('年份');
          if (!same(x.properties, y.properties)) bits.push('字段');
          out.push({ kind: 'node', action: 'edited', name: y.title || y.id, world: w, id: nid, tlId: id, detail: bits.join('、') || '内容' });
        }
      }
    }

    /* 设定（实体） */
    const be = bw.entities || {};
    const ae = aw.entities || {};
    for (const id of new Set([...Object.keys(be), ...Object.keys(ae)])) {
      const x = be[id];
      const y = ae[id];
      if (!x && y) { out.push({ kind: 'entity', action: 'added', name: y.name || id, world: w, id }); continue; }
      if (x && !y) { out.push({ kind: 'entity', action: 'removed', name: x.name || id, world: w, id }); continue; }
      if (x && y && !same(x, y)) {
        const bits: string[] = [];
        if (String(x.name ?? '') !== String(y.name ?? '')) bits.push('名字');
        if (String(x.doc ?? '') !== String(y.doc ?? '')) bits.push('正文');
        if (!same(x.properties, y.properties)) bits.push('字段');
        if (!same(x.frames, y.frames)) bits.push('演变');
        out.push({ kind: 'entity', action: 'edited', name: y.name || id, world: w, id, detail: bits.join('、') || '内容' });
      }
    }

    /* 地图 */
    const bm = new Map<string, AnyRec>((bw.maps || []).map((m: AnyRec) => [m.id, m]));
    const am = new Map<string, AnyRec>((aw.maps || []).map((m: AnyRec) => [m.id, m]));
    for (const id of new Set([...bm.keys(), ...am.keys()])) {
      const x = bm.get(id);
      const y = am.get(id);
      if (!x && y) { out.push({ kind: 'map', action: 'added', name: y.name || id, world: w }); continue; }
      if (x && !y) { out.push({ kind: 'map', action: 'removed', name: x.name || id, world: w }); continue; }
      if (x && y && !same(x, y)) out.push({ kind: 'map', action: 'edited', name: y.name || id, world: w });
    }
  }
  return out;
}
