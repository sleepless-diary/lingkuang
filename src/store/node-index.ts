/** 灵框 · 全库节点索引（第一百六十五轮 · P2 跨世界因果）
 *
 *  为什么需要：因果线（`node.causes`）里存的是**节点 id**，而 id 是全局唯一的（`uid('n')`，
 *  见 `src/store/ids.ts`）。所以"跨世界/跨时间线的因果"**不需要改 md 格式** —— 渲染时把这颗 id
 *  放到全库去找就行，找不到才算断链。
 *
 *  两个约定：
 *    ① 一个 id 可能对应**多个**节点（用户在 Obsidian 里复制了一份 .md）；这里返回数组，
 *       调用方按"当前泳道/当前时间线优先"挑第一个（设计稿 §11「重复 id」那一条）。
 *    ② 索引是**派生数据**，不写入任何文件；调用方按 `WorldData` 的对象身份缓存
 *       （store 每次 update 会换新对象 ⇒ 缓存自然失效）。
 */
import type { NodeRef, WorldData } from './types';

export function buildNodeIndex(data: WorldData | null | undefined): Map<string, NodeRef[]> {
  const map = new Map<string, NodeRef[]>();
  const worldsets = data?.worldsets ?? {};
  for (const [world, ws] of Object.entries(worldsets)) {
    for (const [tlId, tl] of Object.entries(ws.timelines ?? {})) {
      for (const node of tl.nodes ?? []) {
        if (!node || !node.id) continue;
        const arr = map.get(node.id);
        if (arr) arr.push({ world, tlId, node });
        else map.set(node.id, [{ world, tlId, node }]);
      }
    }
  }
  return map;
}

/** 按 id 找一个节点；`prefer` 用来指定"优先哪条线"（当前泳道/当前时间线）。 */
export function findNode(
  index: Map<string, NodeRef[]>,
  id: string,
  prefer?: { world?: string; tlId?: string },
): NodeRef | null {
  const arr = index.get(id);
  if (!arr || !arr.length) return null;
  if (prefer && (prefer.world || prefer.tlId)) {
    const hit = arr.find((r) => (!prefer.world || r.world === prefer.world) && (!prefer.tlId || r.tlId === prefer.tlId));
    if (hit) return hit;
  }
  return arr[0];
}
