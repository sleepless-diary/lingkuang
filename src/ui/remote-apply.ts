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

export interface ApplyResult {
  applied: number;
  created: number;
  updated: number;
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
export function applyRemoteItems(store: Store, items: RemoteApplyItem[]): ApplyResult {
  const res: ApplyResult = { applied: 0, created: 0, updated: 0, skipped: [] };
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
  });
  return res;
}
