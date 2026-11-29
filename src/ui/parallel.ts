/** 灵框 · 并列视图（时间并置）—— `docs/SCALE-DESIGN.md` §3 P1
 *
 *  用户 2026-11-29：「时间线最重要的功能就是时间并置」「上下并列，多世界的事件区分起来比较方便」。
 *
 *  这个模块**不碰 `timeline.ts`**（那套标尺有私有账本，注释明确写着不要再动）：它自己建 DOM、
 *  自己算刻度，只复用三样公共事实：
 *    ① 坐标 = 公历 epoch 秒（`src/calendar.ts`），所有泳道共用同一套 x 映射 ⇒ 天然对齐；
 *    ② 每条时间线自己的历法（`calendarOf(tl)`）；
 *    ③ 节点的 `year` 是**该线历法下的绝对年**（`nodeEpoch` 用本线历法换算）。
 *
 *  每泳道一条标尺，**密度降一档**（标签间距 ≥ 160px，单轨沙盘是 ~72px）：四条泳道 × 每格都标字
 *  会糊成一片。第一泳道（通常是正在编辑的那条）可以密一点，这里先统一 160px，等有人抱怨再说。
 *
 *  视图状态（pan/spacing）是**会话态**：只存这个模块自己的变量，不写数据文件。
 */
import type { Store } from '../store/store';
import { currentWorld } from '../store/store';
import type { Timeline, TimelineNode } from '../store/types';
import { calendarOf, fromEpoch, toEpoch, timePointOf, buildYearTable } from '../calendar';
import type { Calendar, YearTable } from '../calendar';
import { escapeHtml } from './html';
import { buildNodeIndex, findNode } from '../store/node-index';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SEC_PER_YEAR = 31557600;   /* 与 timeline.ts 同一个口径（平均年宽） */
const MAX_LANES = 4;             /* 再多字就挤成一条线（设计稿 §11 的渲染上限） */
const LABEL_GAP = 160;           /* 每泳道标尺：标签间距下限（px） */

interface Lane { world: string; tlId: string; tl: Timeline; }

export interface ParallelView {
  /** 开关（不传 = 取反）；返回开后的状态 */
  toggle(on?: boolean): boolean;
  isOn(): boolean;
  /** 重画（store 变化 / 尺寸变化时由壳调用） */
  render(): void;
}

export function mountParallel(store: Store, host: HTMLElement): ParallelView {
  host.classList.add('lk-parallel');
  host.style.display = 'none';
  let on = false;
  /* 视图：spacing = px/年；panX = 0 年所在屏幕位置（含左端标签列的偏移由 CSS 处理，这里只管轨道内） */
  const view = { panX: 60, spacing: 2 };
  let laneSig = '';              /* 泳道集合的签名：换了世界/时间线就重新 fit */
  let fitted = false;
  let lastW = 0;                 /* 上次数到的轨道宽度：宽度变了要重 fit（面板开合会改宽度） */
  let userMoved = false;         /* 用户自己缩放/平移过 ⇒ 不再自动 fit（别抢他的视图） */

  /* ── 年份读法：与 timeline.ts 的 bigYear 同规则（|y|≥1万 读成 300万/1.2亿）── */
  function bigYear(y: number): string {
    const trim = (n: number): string => String(Math.round(n * 10) / 10).replace(/\.0$/, '');
    const abs = Math.abs(y);
    if (abs >= 1e8) return `${trim(y / 1e8)}亿`;
    if (abs >= 1e4) return `${trim(y / 1e4)}万`;
    return String(y);
  }

  /** 某一年的起点 epoch 秒（按该泳道的历法） */
  function yearEpoch(cal: Calendar, y: number, table?: YearTable): number {
    return toEpoch(cal, timePointOf(Math.floor(y), { month: 1, day: 1 }), table);
  }
  /** 节点在统一坐标里的 epoch 秒（月/日/时…有就带上，尊重节点自己的精度） */
  function nodeEpoch(cal: Calendar, n: TimelineNode, table?: YearTable): number {
    const tp = timePointOf(n.year ?? 0, {
      month: n.month ?? 1,
      day: n.day ?? 1,
      hour: n.hour ?? 0,
      minute: n.minute ?? 0,
    });
    return toEpoch(cal, tp, table);
  }

  /* ── 泳道选择（会话态，存 localStorage）──
     默认 = 当前世界里**有节点**的时间线；用户点 × / ＋ 之后变成显式清单（**可以跨世界**）。
     存的是 {world, tlId} 引用：时间线改名/删掉之后，读出来时按存在性过滤，不会崩。 */
  const LS_KEY = 'lingkuang-lanes';
  interface LaneRef { world: string; tlId: string; }

  function readSel(): LaneRef[] | null {
    try {
      const a = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (!Array.isArray(a)) return null;
      const ok = a.filter((x) => x && typeof x.world === 'string' && typeof x.tlId === 'string'
        && !!store.data.worldsets[x.world]?.timelines?.[x.tlId]);
      return ok.length ? ok : null;
    } catch { return null; }
  }
  function writeSel(refs: LaneRef[]): void {
    try { localStorage.setItem(LS_KEY, JSON.stringify(refs)); } catch { /* 存不了不挡用 */ }
  }
  function laneOf(ref: LaneRef): Lane | null {
    const ws = store.data.worldsets[ref.world];
    const tl = ws?.timelines?.[ref.tlId];
    return ws && tl ? { world: ref.world, tlId: ref.tlId, tl } : null;
  }
  /** 默认泳道：当前世界里**有节点**的时间线；一个都没有就退到当前选中的那条。 */
  function defaultRefs(): LaneRef[] {
    const ws = currentWorld(store);
    const ids = (ws.order ?? []).filter((id) => ws.timelines[id]);
    const withNodes = ids.filter((id) => (ws.timelines[id].nodes?.length ?? 0) > 0);
    const pick = withNodes.length ? withNodes : (store.activeTimeline && ws.timelines[store.activeTimeline] ? [store.activeTimeline] : ids.slice(0, 1));
    /* 当前选中的那条排第一（它通常是正在编的），其余按 order */
    const sorted = pick.slice().sort((a, b) => (a === store.activeTimeline ? -1 : b === store.activeTimeline ? 1 : 0));
    return sorted.slice(0, MAX_LANES).map((tlId) => ({ world: ws.name, tlId }));
  }
  function resolveLanes(): Lane[] {
    const sel = readSel() ?? defaultRefs();
    return sel.map(laneOf).filter((x): x is Lane => !!x).slice(0, MAX_LANES);
  }

  /** 这条泳道的父线（fork）：并列里要画"随主线重置"的循环带 */
  function parentOf(tl: Timeline): Timeline | undefined {
    const fork = tl.fork;
    if (!fork || fork.inherit === false) return undefined;
    const ws = store.data.worldsets[store.activeWorld];
    const byId = ws?.timelines?.[fork.tlId];
    if (byId && byId !== tl) return byId;
    return Object.values(ws?.timelines ?? {}).find((t) => t !== tl && String(t.name ?? '') === String(fork.tlName ?? ''));
  }

  /** 循环区间（与 timeline.ts 的 loopRange 同口径，但按泳道自己的历法换算 x） */
  /** ⚠️ 端点 id 属于**父线**（循环是父线建的）；换算年份要用父线的节点表找，
      但 x 要按**本泳道的历法**算 —— 两个 tl 参数不能混（第一版把两者都用本泳道，
      结果子线里找不到父线的节点 ⇒ 循环带根本不出现）。 */
  function loopSpan(
    L: { startId?: string; startAt?: { year: number }; endId?: string; endAt?: { year: number } },
    refTl: Timeline,
    calTl: Timeline,
  ): { x0: number; x1: number } | null {
    const cal = calendarOf(calTl);
    const yOf = (id?: string, at?: { year: number }) => (id ? (refTl.nodes ?? []).find((n) => n.id === id)?.year : at?.year);
    const sy = yOf(L.startId, L.startAt), ey = yOf(L.endId, L.endAt);
    if (sy === undefined || ey === undefined) return null;
    const x = (y: number) => (yearEpoch(cal, y) / SEC_PER_YEAR) * view.spacing + view.panX;
    return { x0: x(Math.min(sy, ey)), x1: x(Math.max(sy, ey)) };
  }

  /** 一条泳道在"分支"语境下要多画的东西：继承来的父线节点 + 改写段（P3 收尾） */
  function branchInfo(lane: Lane): { parent: Timeline | null; inherited: TimelineNode[]; rewrite: TimelineNode[]; forkEpoch: number } {
    const parent = parentOf(lane.tl) ?? null;
    if (!parent) return { parent: null, inherited: [], rewrite: [], forkEpoch: 0 };
    const cal = calendarOf(lane.tl);
    const ys = (parent.nodes ?? []).map((n) => n.year ?? 0);
    const table = ys.length ? buildYearTable(cal, Math.min(...ys) - 50, Math.max(...ys) + 50) : undefined;
    const forkNode = lane.tl.fork?.nodeId ? (parent.nodes ?? []).find((n) => n.id === lane.tl.fork!.nodeId) : undefined;
    const forkEpoch = forkNode ? nodeEpoch(cal, forkNode, table) : Number.POSITIVE_INFINITY;
    const ownOrigins = new Set((lane.tl.nodes ?? []).map((n) => n.origin).filter(Boolean) as string[]);
    const ownIds = new Set((lane.tl.nodes ?? []).map((n) => n.id));
    const inherited = (parent.nodes ?? []).filter((n) => !ownIds.has(n.id) && !ownOrigins.has(n.id) && nodeEpoch(cal, n, table) <= forkEpoch);
    const rewrite = (lane.tl.nodes ?? []).filter((n) => nodeEpoch(cal, n, table) < forkEpoch);
    return { parent, inherited, rewrite, forkEpoch };
  }

  function laneHtml(lane: Lane): string {
    const cal = calendarOf(lane.tl);
    const bi = branchInfo(lane);
    const branchCls = bi.parent ? ' is-branch' : '';
    const prefix = bi.parent ? '<span class="lk-lane__branch" title="分支：继承自「' + escapeHtml(bi.parent.name) + '」">├─</span>' : '';
    return `<div class="lk-lane${branchCls}" data-lane="${escapeHtml(lane.tlId)}" data-world="${escapeHtml(lane.world)}">
      <div class="lk-lane__head">
        <div class="lk-lane__title">
          ${prefix}<b class="lk-lane__name" title="${escapeHtml(lane.tl.name)}">${escapeHtml(lane.tl.name)}</b>
          <button class="lk-lane__x" title="从并置里收掉这条（不删时间线）">×</button>
        </div>
        <span class="lk-lane__meta">${escapeHtml(lane.world)} · ${escapeHtml(cal.name || '默认历法')}${(lane.tl.fork?.atIteration ?? 1) > 1 ? ` · 第 ${lane.tl.fork!.atIteration} 轮` : ''}</span>
      </div>
      <div class="lk-lane__body">
        <div class="lk-lane__scale"></div>
        <div class="lk-lane__track"></div>
      </div>
    </div>`;
  }

  /** 画一条泳道的刻度和节点（共用 view，所以所有泳道永远对齐）。
   *  ⚠️ 每泳道的**刻度是按它自己的历法算的**，所以跨历法时年份边界不在同一个 x —— 这是对的：
   *  同一时刻，不同星球本来就处于不同年份。 */
  function paintLane(body: HTMLElement, lane: Lane): void {
    const scale = body.querySelector<HTMLElement>('.lk-lane__scale');
    const track = body.querySelector<HTMLElement>('.lk-lane__track');
    if (!scale || !track) return;
    const W = body.clientWidth;
    if (!(W > 0)) return;
    const cal = calendarOf(lane.tl);
    const ys = lane.tl.nodes.map((n) => n.year ?? 0);
    const table = ys.length ? buildYearTable(cal, Math.min(...ys) - 50, Math.max(...ys) + 50) : undefined;

    const xToYear = (x: number): number => (x - view.panX) / view.spacing;
    const yAt0 = xToYear(0), yAtW = xToYear(W);
    /* 步长：让相邻标签至少隔 LABEL_GAP —— 这就是"密度降一档"的落点 */
    /* ⚠️ 要的是"**至少** LABEL_GAP 那么宽"，不是"最接近" —— 取最接近会出现
       500 年/格 × 0.24px/年 = 121px（小于 160），四条泳道照样挤。所以向上取整到 1/2/5/10 档。 */
    const need = Math.max(1, LABEL_GAP / Math.max(1e-6, view.spacing));
    const pow = Math.pow(10, Math.floor(Math.log10(need)));
    const mant = need / pow;
    const step = (mant <= 1 ? 1 : mant <= 2 ? 2 : mant <= 5 ? 5 : 10) * pow;

    let ticks = '';
    const startYear = Math.floor(yAt0 / step) * step;
    for (let y = startYear; y <= yAtW + step; y += step) {
      const x = (yearEpoch(cal, y, table) / SEC_PER_YEAR) * view.spacing + view.panX;
      if (x < -60 || x > W + 60) continue;
      const tp = fromEpoch(cal, yearEpoch(cal, y, table), table);
      ticks += `<div class="lk-tick" style="left:${x}px;"><span>${escapeHtml(bigYear(tp.anchor.year))}年</span></div>`;
    }
    scale.innerHTML = ticks;

    let nodes = '';
    /* 分支泳道：先铺**继承来的父线历史**（暗色虚线圆点，pointer-events:none 由 CSS 管） */
    const bi = branchInfo(lane);
    for (const n of bi.inherited) {
      const x = (nodeEpoch(cal, n, table) / SEC_PER_YEAR) * view.spacing + view.panX;
      const yearTxt = `${bigYear(n.year ?? 0)} 年`;
      nodes += `<div class="tl__n is-inherited" style="left:${x}px;pointer-events:none;" title="继承自「${escapeHtml(bi.parent?.name ?? '')}」· ${escapeHtml(n.title)}（只读）">
        <div class="cap"></div><div class="tl__name">${escapeHtml(n.title)}<span class="tl__year">${escapeHtml(yearTxt)}</span></div>
      </div>`;
    }
    for (const n of lane.tl.nodes ?? []) {
      const e = nodeEpoch(cal, n, table);
      const x = (e / SEC_PER_YEAR) * view.spacing + view.panX;
      /* 不做水平裁剪：泳道只有几条、节点也就几十个，交给容器 overflow:hidden 裁；
         按视窗裁会在"视图刚打开、宽度还没量准"时把节点整批漏掉（实测过：刻度画了、节点没了） */
      const yearTxt = `${bigYear(n.year ?? 0)} 年`;
      const cls = n.type === 'story_event' ? ' is-story' : n.type === 'world_event' ? ' is-world' : '';
      nodes += `<div class="tl__n${cls}" data-id="${escapeHtml(n.id)}" style="left:${x}px;" title="${escapeHtml(n.title)} · ${escapeHtml(yearTxt)}">
        <div class="cap"></div><div class="tl__name">${escapeHtml(n.title)}<span class="tl__year">${escapeHtml(yearTxt)}</span></div>
      </div>`;
    }
    /* 改写段：自己的事件里比分叉点更早的那些（= 回到过去改写）；色带与单轨沙盘同一套观感 */
    if (bi.rewrite.length) {
      const xs = bi.rewrite.map((n) => (nodeEpoch(cal, n, table) / SEC_PER_YEAR) * view.spacing + view.panX);
      const x0 = Math.min(...xs), xf = (bi.forkEpoch / SEC_PER_YEAR) * view.spacing + view.panX;
      nodes = `<div class="lk-lane__rewrite" style="left:${Math.min(x0, xf)}px;width:${Math.max(2, Math.abs(xf - x0))}px;" title="改写段：回到过去改写了这一段（父线不受影响）"></div>` + nodes;
    }
    track.innerHTML = nodes;
    /* ── 标签分层（第一百七十轮）：泳道只有 ~100px 高，事件挨得近时名字会叠在一起。
       做法：按 x 排序，逐个别"这一行最远排到哪"，放不下就往下一层（上/下两带各最多 3 层）；
       三层都放不下就折叠（只留圆点，悬停出名字）—— 和单轨沙盘同一套取舍，只是更省地方。 */
    const nameEls = Array.from(track.querySelectorAll<HTMLElement>('.tl__n')).map((el) => ({
      el,
      x: parseFloat(el.style.left || '0'),
      story: el.classList.contains('is-story'),
      name: el.querySelector<HTMLElement>('.tl__name'),
    })).filter((it) => it.name).sort((a, b) => a.x - b.x);
    const lastRight: Record<'up' | 'down', number[]> = { up: [], down: [] };
    const MAX_TIER = 3;
    for (const it of nameEls) {
      const w = it.name!.getBoundingClientRect().width || 40;
      const left = it.x - w / 2, right = it.x + w / 2;
      const band: 'up' | 'down' = it.story ? 'up' : 'down';
      const arr = lastRight[band];
      let tier = 0;
      while (tier < MAX_TIER) {
        const last = arr[tier] ?? Number.NEGATIVE_INFINITY;
        if (left > last + 4) break;
        tier++;
      }
      if (tier >= MAX_TIER) { it.el.classList.add('is-label-folded'); continue; }
      arr[tier] = right;
      it.el.dataset.tier = String(tier);
      it.name!.style.top = `${band === 'up' ? -19 - tier * 15 : 22 + tier * 15}px`;
    }

    /* 父线的循环如果开了 withBranches，子泳道在区间里也画一条淡色带（设计稿 §10.3） */
    const parent = parentOf(lane.tl);
    if (parent) {
      const loops = (parent.loops ?? []).filter((L) => L.withBranches);
      for (const L of loops) {
        const sp = loopSpan(L, parent, lane.tl);
        if (!sp) continue;
        const w = Math.max(2, sp.x1 - sp.x0);
        track.innerHTML += `<div class="lk-lane__loop" style="left:${sp.x0}px;width:${w}px;" title="「${escapeHtml(L.name)}」打开了含分支：这段随主线一起重置"></div>`;
      }
    }
  }

  /* ── 跨泳道因果线（P2 的核心：这就是"事件传播"长什么样）──
     数据仍是 `node.causes`（md 一个字没改）；这里只是把 id 拿到**全库**去解析，
     目标落在别的泳道上时画一条曲线过去。同一泳道内的因果由单轨沙盘那边负责，这里不重复画。
     坐标用 getBoundingClientRect 相对**滚动容器**算（并列是纵向滚动的），
     所以还要加上 host.scrollTop。 */
  function drawWires(lanes: Lane[]): void {
    let svg = host.querySelector<SVGSVGElement>('#lk-par-wires');
    if (!svg) {
      svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
      svg.id = 'lk-par-wires';
      host.appendChild(svg);
    }
    svg.setAttribute('width', String(host.clientWidth));
    svg.setAttribute('height', String(host.scrollHeight));
    const defs = `<defs><marker id="lk-wire-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
      <path d="M0,0.5 L6,3.5 L0,6.5 z" fill="var(--accent-ink)"/></marker></defs>`;
    const hostRect = host.getBoundingClientRect();
    const rows = Array.from(host.querySelectorAll<HTMLElement>('.lk-lane'));
    const laneAt = new Map<string, number>();
    lanes.forEach((l, i) => laneAt.set(l.world + '/' + l.tlId, i));
    const idx = buildNodeIndex(store.data);
    const paths: string[] = [];
    rows.forEach((row, i) => {
      const lane = lanes[i];
      if (!lane) return;
      const track = row.querySelector<HTMLElement>('.lk-lane__track');
      if (!track) return;
      for (const el of Array.from(track.querySelectorAll<HTMLElement>('.tl__n'))) {
        const id = el.dataset.id ?? '';
        const n = (lane.tl.nodes ?? []).find((x) => x.id === id);
        if (!n) continue;
        for (const cid of n.causes ?? []) {
          const hit = findNode(idx, cid);
          if (!hit) continue;                         /* 断链：目标不存在，不画 */
          const j = laneAt.get(hit.world + '/' + hit.tlId);
          if (j === undefined || j === i) continue;   /* 只画**跨泳道**的（同泳道归单轨沙盘） */
          const target = rows[j]?.querySelector<HTMLElement>(`.tl__n[data-id="${cid}"]`);
          if (!target) continue;
          const a = el.getBoundingClientRect();
          const b = target.getBoundingClientRect();
          const x1 = a.left + a.width / 2 - hostRect.left;
          const y1 = a.top + a.height / 2 - hostRect.top + host.scrollTop;
          const x2 = b.left + b.width / 2 - hostRect.left;
          const y2 = b.top + b.height / 2 - hostRect.top + host.scrollTop;
          const dy = y2 - y1;
          /* 控制点沿竖直方向分，落点从目标的正上方/正下方进入 ⇒ 箭头不会横着糊在名字上 */
          const d = `M ${x1} ${y1} C ${x1} ${y1 + dy * 0.45}, ${x2} ${y2 - dy * 0.45}, ${x2} ${y2}`;
          const tlName = hit.world === lane.world
            ? (store.data.worldsets[hit.world]?.timelines?.[hit.tlId]?.name ?? hit.tlId)
            : `${hit.world} · ${store.data.worldsets[hit.world]?.timelines?.[hit.tlId]?.name ?? hit.tlId}`;
          paths.push(`<path class="lk-wire" d="${d}" marker-end="url(#lk-wire-arrow)"><title>→ ${escapeHtml(tlName)} · ${escapeHtml(hit.node.title)}</title></path>`);
        }
      }
    });
    svg.innerHTML = defs + paths.join('');
  }

  /** 「＋ 泳道」的下拉：所有世界里还没上镜的时间线，按世界分组列出。
   *  自己画一个小菜单（别 import shell 的 openMenu —— 那是壳的私有函数，跨模块借用会把两边绑死）。 */
  function openLaneMenu(anchor: HTMLElement, current: Lane[]): void {
    const have = new Set(current.map((l) => l.world + '/' + l.tlId));
    const items: { label: string; add: LaneRef }[] = [];
    for (const [wname, ws] of Object.entries(store.data.worldsets)) {
      for (const id of ws.order ?? []) {
        const tl = ws.timelines[id];
        if (!tl || have.has(wname + '/' + id)) continue;
        items.push({ label: `${wname} · ${tl.name}（${tl.nodes?.length ?? 0} 个事件）`, add: { world: wname, tlId: id } });
      }
    }
    const menu = document.createElement('div');
    menu.className = 'lk-lane-menu';
    menu.innerHTML = items.length
      ? items.map((it, i) => `<button class="lk-lane-menu__item" data-i="${i}">${escapeHtml(it.label)}</button>`).join('')
      : '<div class="lk-lane-menu__empty">没有别的可选时间线了</div>';
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${Math.round(r.left)}px`;
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    const onDoc = (ev: MouseEvent): void => { if (!menu.contains(ev.target as Node)) close(); };
    const close = (): void => { menu.remove(); document.removeEventListener('mousedown', onDoc, true); };
    document.addEventListener('mousedown', onDoc, true);
    menu.querySelectorAll<HTMLElement>('.lk-lane-menu__item').forEach((b) => {
      b.addEventListener('click', () => {
        const it = items[Number(b.dataset.i)];
        if (!it) return;
        writeSel([...current.map((l) => ({ world: l.world, tlId: l.tlId })), it.add]);
        close();
        userMoved = false;
        render();
      });
    });
  }

  function render(): void {
    if (!on) return;
    const lanes = resolveLanes();
    if (!lanes.length) {
      host.innerHTML = `<div class="lk-parallel__empty">这个世界还没有时间线 —— 先建一条，再来并置。</div>`;
      return;
    }
    host.innerHTML = `<div class="lk-parallel__bar">
        <span class="lk-parallel__title">时间并置</span>
        <span class="lk-parallel__hint">同一时刻垂直对齐 · 每行用自己的历法读数</span>
        <button class="lk-tab-act is-text" id="par-add" title="再加一条时间线（可跨世界）">＋ 泳道</button>
      </div>` + lanes.map(laneHtml).join('');
    const sig = lanes.map((l) => l.world + '/' + l.tlId).join('|');
    if (sig !== laneSig) { laneSig = sig; fitted = false; }
    const firstBody = host.querySelector<HTMLElement>('.lk-lane__body');
    const W = firstBody?.clientWidth ?? 0;
    /* 第一次进来（或换了泳道）先把所有节点 fit 进视窗 —— 否则百万年跨度的世界一打开就是空白，
       用户会以为"并列没显示内容"（单轨沙盘是 fitAll 干这件事）。 */
    /* 何时重 fit：没手动动过视图，且（还没 fit 过 / 换了泳道 / 宽度明显变了）。
       ⚠️ 宽度这一条是实测出来的：并列刚打开那一帧量到的宽度可能还是旧布局的（面板正开着），
       按它 fit 出来的 spacing 偏大，两头节点就被甩出画外 —— 看着像"泳道里没有节点"。 */
    const needFit = !userMoved && (!fitted || sig !== laneSig || Math.abs(W - lastW) > 60);
    if (needFit && W > 40) {
      const all = lanes.flatMap((l) => {
        const cal = calendarOf(l.tl);
        const ys = l.tl.nodes.map((n) => n.year ?? 0);
        const table = ys.length ? buildYearTable(cal, Math.min(...ys) - 50, Math.max(...ys) + 50) : undefined;
        /* 分支泳道还要算上**继承来的**节点：子线可能一个自有节点都没有，只靠继承那段撑画面 */
        const extra = branchInfo(l).inherited.map((n) => nodeEpoch(cal, n, table) / SEC_PER_YEAR);
        return [...l.tl.nodes.map((n) => nodeEpoch(cal, n, table) / SEC_PER_YEAR), ...extra];
      });
      if (all.length) {
        const lo = Math.min(...all), hi = Math.max(...all);
        const span = Math.max(1, hi - lo);
        view.spacing = Math.min(60, Math.max(0.02, (W - 120) / span));
        view.panX = 60 - lo * view.spacing;
      }
      fitted = true;
      lastW = W;
    }
    host.querySelectorAll<HTMLElement>('.lk-lane').forEach((row, i) => {
      const body = row.querySelector<HTMLElement>('.lk-lane__body');
      if (body) paintLane(body, lanes[i]);
    });

    /* ── 泳道增删（写 localStorage；下次进来还是这个清单）── */
    const refsOf = (): LaneRef[] => lanes.map((l) => ({ world: l.world, tlId: l.tlId }));
    host.querySelectorAll<HTMLElement>('.lk-lane__x').forEach((btn, i) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (lanes.length <= 1) return;          /* 至少留一条（全收掉就回默认，等于没操作） */
        const refs = refsOf();
        refs.splice(i, 1);
        writeSel(refs);
        userMoved = false;                      /* 集合变了 ⇒ 重新 fit */
        render();
      });
    });
    host.querySelector('#par-add')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openLaneMenu(ev.currentTarget as HTMLElement, lanes);
    });
    drawWires(lanes);
  }

  /* ── 交互：滚轮缩放、拖动平移（所有泳道共用一套 view，所以一起动）── */
  let dragging = false;
  let dragX = 0;
  let dragPan = 0;
  host.addEventListener('wheel', (e) => {
    if (!on) return;
    e.preventDefault();
    const r = host.getBoundingClientRect();
    const mx = e.clientX - r.left - 0;
    userMoved = true;
    const tAt = (mx - view.panX) / view.spacing;     /* 鼠标底下是"第几年" */
    const factor = Math.exp(-e.deltaY * 0.0015);
    const next = Math.min(200, Math.max(0.02, view.spacing * factor));
    view.spacing = next;
    view.panX = mx - tAt * next;                     /* 锚点钉住：缩放时鼠标底下那一年不动 */
    render();
  }, { passive: false });
  host.addEventListener('pointerdown', (e) => {
    if (!on) return;
    const t = e.target as HTMLElement;
    if (t.closest('.tl__n, .lk-lane__head')) return;  /* 节点/左列不参与平移 */
    dragging = true;
    userMoved = true;
    dragX = e.clientX;
    dragPan = view.panX;
    host.setPointerCapture?.(e.pointerId);
  });
  host.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    view.panX = dragPan + (e.clientX - dragX);
    render();
  });
  const endDrag = (): void => { dragging = false; };
  host.addEventListener('pointerup', endDrag);
  host.addEventListener('pointercancel', endDrag);

  return {
    toggle(next?: boolean): boolean {
      on = next ?? !on;
      host.style.display = on ? '' : 'none';
      if (on) render();
      return on;
    },
    isOn(): boolean { return on; },
    render,
  };
}
