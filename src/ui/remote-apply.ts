/** 灵框 · 手机推来的条目落到桌面（第三百一十四轮）
 *
 *  手机是对账里点了「手机 → 电脑」：它把**手机这边改过的条目**（新增 / 改过正文）发过来，
 *  这边把它们写进 store（写盘照旧由 `src/main.ts` 的 vault 落盘负责，别在这里碰文件）。
 *
 *  几条约定：
 *   · 按**名字**认人：世界里已有同名实体 / 同标题节点 ⇒ 覆盖正文；没有 ⇒ 新建；
 *   · 实体挂到同名的类型上；类型不存在就用这个世界的第一个类型（手机侧本来就不知道 typeId）；
 *   · 时间线找不到就跳过并报出来 —— 不替用户在电脑上凭空建一条时间线；
 *   · 全部改动塞进**一次** `store.update`：一批推过来只重画一次，也天然算一步撤销。
 */

import type { Store } from '../store/store';
import { uid } from '../store/ids';
import { ensureEntityTypes } from '../store/entities';

export interface RemoteApplyItem {
  world?: string;
  kind?: 'entity' | 'node';
  /** 实体名 / 事件标题 */
  name?: string;
  title?: string;
  type?: string;
  timeline?: string;
  year?: number;
  doc?: string;
}

export interface RemoteMapPatch {
  world?: string;
  name?: string;
  markers?: { label?: string; x?: number; y?: number }[];
  /** 区域：points 是**归一化 0~1** 的折线（至少 3 点），电脑这边换成像素 + SVG path */
  regions?: { name?: string; fill?: string; points?: [number, number][] }[];
  /** 开放线：points 同样是归一化 0~1 */
  lines?: { kind?: string; points?: [number, number][] }[];
}

export interface ApplyResult {
  applied: number;
  created: number;
  updated: number;
  /** 地图上新增了几个标记 */
  mapMarkers?: number;
  /** 地图上新增/替换了几个区域或线 */
  mapShapes?: number;
  /** 没写进去的（名字 + 原因） */
  skipped: string[];
}

function defaultFields(fields: { name: string; type: string }[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields || []) {
    out[f.name] = f.type === 'number' ? 0 : f.type === 'boolean' ? false : f.type === 'list' ? [] : '';
  }
  return out;
}

/** 把一批条目写进 store。返回写了几条、其中新建/更新各几条、跳过了哪些。 */
export function applyRemoteItems(store: Store, items: RemoteApplyItem[], maps?: RemoteMapPatch[]): ApplyResult {
  const res: ApplyResult = { applied: 0, created: 0, updated: 0, mapMarkers: 0, skipped: [] };
  store.update((d) => {
    for (const it of items) {
      const world = String(it.world || '').trim();
      const kind = it.kind === 'node' ? 'node' : 'entity';
      const name = String((kind === 'node' ? it.title : it.name) || it.name || it.title || '').trim();
      const doc = String(it.doc || '');
      if (!world || !name) { res.skipped.push(`${name || '（没名字）'}：缺世界或名字`); continue; }
      let ws = d.worldsets[world];
      if (!ws) {
        /* 手机上新建过一整个世界：电脑这边也建出来（跟 addWorld 一个形状） */
        ws = d.worldsets[world] = { name: world, timelines: {}, order: [], docs: {} };
        ensureEntityTypes(ws);
      }

      if (kind === 'entity') {
        if (!ws.entities) ws.entities = {};
        if (!ws.entityTypes) ws.entityTypes = {};
        const typeName = String(it.type || '').trim();
        const typeId = (typeName && Object.values(ws.entityTypes).find((t) => t.name === typeName)?.id)
          || Object.keys(ws.entityTypes)[0]
          || '';
        const hit = Object.values(ws.entities).find((e) => e.name === name);
        if (hit) {
          hit.doc = doc;
          if (typeId && ws.entityTypes[typeId]) hit.typeId = typeId;
          res.updated++;
        } else {
          const id = uid('e');
          ws.entities[id] = {
            id,
            typeId: typeId || 'default',
            name,
            doc,
            properties: defaultFields(typeId ? ws.entityTypes[typeId]?.fields : undefined) as never,
          };
          res.created++;
        }
        res.applied++;
        continue;
      }

      /* 节点：时间线要按名字找到；找不到就别造，报出来 */
      const tlName = String(it.timeline || '').trim();
      const tl = Object.values(ws.timelines || {}).find((t) => t.name === tlName);
      if (!tl) { res.skipped.push(`${name}：电脑上没有「${tlName || '（没写时间线）'}」这条时间线`); continue; }
      const year = Number.isFinite(it.year) ? Number(it.year) : 0;
      const node = (tl.nodes || []).find((n) => n.title === name);
      if (node) {
        node.doc = doc;
        node.year = year;
        res.updated++;
      } else {
        const id = uid('n');
        tl.nodes = tl.nodes || [];
        tl.nodes.push({
          id,
          kind: '事件',
          title: name,
          year,
          precision: 'year',
          type: 'world_event',
          doc,
          properties: {},
        } as never);
        res.created++;
      }
      res.applied++;
    }

    /* 地图标记（第三百二十一轮）：手机那边标的点推过来，按 label 去重 —— 重复推不会叠 */
    for (const mp of maps || []) {
      const world = String(mp.world || '').trim();
      const ws = world ? d.worldsets[world] : null;
      if (!ws) { res.skipped.push(`地图（${world || '没写世界'}）：电脑上没有这个世界`); continue; }
      const list: NonNullable<typeof ws.maps> = ws.maps || [];
      const name = String(mp.name || '').trim();
      /* 电脑上还没有地图 ⇒ 建一张空的（900×500，跟桌面默认一致）。不建的话手机上标的点无处可放 */
      if (!list.length) {
        const fresh = { id: uid('m'), name: name || '默认地图', width: 900, height: 500, markers: [], regions: [], paths: [] };
        ws.maps = [fresh];
        res.skipped.push(`地图（${world}）：电脑上原本没有，建了一张空的「${fresh.name}」`);
      }
      const owned = ws.maps || list;
      const m = (name && owned.find((x) => x.name === name)) || owned[0];
      m.markers = m.markers || [];
      for (const k of mp.markers || []) {
        const label = String((k && k.label) || '').trim();
        if (!label) continue;
        if (m.markers.some((x) => x.label === label)) continue;
        m.markers.push({ id: uid('mk'), x: Number(k.x) || 0, y: Number(k.y) || 0, label });
        res.mapMarkers = (res.mapMarkers || 0) + 1;
      }

      /* 区域与开放线（第三百二十三轮）：手机给的是归一化点，这边换成像素 + SVG path */
      const W = m.width || 900;
      const H = m.height || 500;
      const toPx = (pts: [number, number][] | undefined): [number, number][] =>
        (pts || [])
          .filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
          .map((p) => [Number(p[0]) * W, Number(p[1]) * H] as [number, number]);
      for (const rg of mp.regions || []) {
        const name = String((rg && rg.name) || '').trim();
        if (!name) continue;
        const pts = toPx(rg.points);
        if (pts.length < 3) continue;
        const path = 'M' + pts.map((p) => `${Math.round(p[0])} ${Math.round(p[1])}`).join('L') + 'Z';
        const existing = (m.regions || []).find((x) => x.name === name);
        if (existing) {
          /* 同名区域：手机那边是新画的，直接换掉形状 */
          existing.points = pts;
          existing.path = path;
          if (rg.fill) existing.fill = rg.fill;
        } else {
          m.regions = m.regions || [];
          m.regions.push({ id: uid('rg'), name, path, points: pts, fill: rg.fill || '' });
        }
        res.mapShapes = (res.mapShapes || 0) + 1;
      }
      for (const ln of mp.lines || []) {
        const pts = toPx(ln && ln.points);
        if (pts.length < 2) continue;
        m.lines = m.lines || [];
        const key = JSON.stringify(pts.map((p) => [Math.round(p[0]), Math.round(p[1])]));
        if (m.lines.some((x) => JSON.stringify((x.points || []).map((p) => [Math.round(p[0]), Math.round(p[1])])) === key)) continue;
        m.lines.push({ id: uid('ln'), kind: (ln.kind as never) || 'river', points: pts } as never);
        res.mapShapes = (res.mapShapes || 0) + 1;
      }
    }
  });
  return res;
}
