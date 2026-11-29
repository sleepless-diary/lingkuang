/** 灵框 · 跨时间线挑节点（第一百六十五轮 · P2）
 *
 *  为什么单开一个：因果线的目标可能**不在当前这条时间线**（跨世界/跨时间线），
 *  而「吸管」只能在当前画布上点 —— 那种目标根本不在画面里。所以给一个按名字挑的入口。
 *  `节点面板` 和 `创建节点面板` 都要用同一份，避免两处各写一套菜单（写过一次就会漂）。
 */
import type { Store } from '../store/store';
import { findNode, buildNodeIndex } from '../store/node-index';
import { escapeHtml } from './html';

export interface NodePickOpts {
  /** 排除哪条时间线（通常是当前正在编的这条） */
  excludeTlId?: string;
  /** 排除哪些节点 id（已经加过的） */
  excludeIds?: Set<string>;
  /** 挑中回调：给 id 和「世界 · 时间线 · 事件」这种说明 */
  onPick: (id: string) => void;
}

const MAX_ITEMS = 60;

export function openNodePick(store: Store, anchor: HTMLElement, opts: NodePickOpts): void {
  const excludeTl = opts.excludeTlId;
  const excludeIds = opts.excludeIds ?? new Set<string>();
  const items: { label: string; id: string; world: string }[] = [];
  for (const [wname, ws] of Object.entries(store.data.worldsets)) {
    for (const [tid, tl] of Object.entries(ws.timelines ?? {})) {
      if (tid === excludeTl) continue;
      for (const n of tl.nodes ?? []) {
        if (excludeIds.has(n.id)) continue;
        items.push({ label: `${wname} · ${tl.name} · ${n.title}（${n.year}）`, id: n.id, world: wname });
      }
    }
  }
  items.sort((a, b) => a.label.localeCompare(b.label, 'zh'));
  const shown = items.slice(0, MAX_ITEMS);

  const menu = document.createElement('div');
  menu.className = 'lk-lane-menu';
  menu.innerHTML = shown.length
    ? shown.map((it, i) => `<button class="lk-lane-menu__item" data-i="${i}">${escapeHtml(it.label)}</button>`).join('')
      + (items.length > MAX_ITEMS ? `<div class="lk-lane-menu__empty">只列出前 ${MAX_ITEMS} 条（共 ${items.length} 条）</div>` : '')
    : '<div class="lk-lane-menu__empty">其他时间线里还没有事件</div>';
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.round(r.left)}px`;
  menu.style.top = `${Math.round(r.bottom + 4)}px`;

  const onDoc = (m: MouseEvent): void => { if (!menu.contains(m.target as Node)) close(); };
  const close = (): void => { menu.remove(); document.removeEventListener('mousedown', onDoc, true); };
  document.addEventListener('mousedown', onDoc, true);
  menu.querySelectorAll<HTMLElement>('.lk-lane-menu__item').forEach((b) => {
    b.addEventListener('click', () => {
      const it = shown[Number(b.dataset.i)];
      close();
      if (it) opts.onPick(it.id);
    });
  });
}

/** 一个因果 id 现在指向哪：本地有就本地；本地没有但全库有 ⇒ 跨线；全库都没有 ⇒ 断链。 */
export function describeCause(
  store: Store,
  currentTlId: string | undefined,
  id: string,
): { kind: 'local' | 'cross' | 'missing'; label: string; title: string } {
  const idx = buildNodeIndex(store.data);
  const hit = findNode(idx, id);
  if (!hit) return { kind: 'missing', label: id, title: `目标不在了（id ${id}）—— 可能删了，或文件还在同步` };
  const tlName = store.data.worldsets[hit.world]?.timelines?.[hit.tlId]?.name ?? hit.tlId;
  if (hit.tlId === currentTlId && hit.world === store.activeWorld) {
    return { kind: 'local', label: hit.node.title, title: `${hit.node.title}（本线）` };
  }
  return { kind: 'cross', label: hit.node.title, title: `跨线：${hit.world} · ${tlName} · ${hit.node.title}` };
}
