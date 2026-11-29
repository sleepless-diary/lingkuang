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

  /** 挑泳道：当前世界里**有节点**的时间线；一个都没有就退到当前选中的那条。 */
  function pickLanes(): Lane[] {
    const ws = currentWorld(store);
    const ids = (ws.order ?? []).filter((id) => ws.timelines[id]);
    const withNodes = ids.filter((id) => (ws.timelines[id].nodes?.length ?? 0) > 0);
    const pick = withNodes.length ? withNodes : (store.activeTimeline && ws.timelines[store.activeTimeline] ? [store.activeTimeline] : ids.slice(0, 1));
    /* 当前选中的那条排第一（它通常是正在编的），其余按 order */
    const sorted = pick.slice().sort((a, b) => (a === store.activeTimeline ? -1 : b === store.activeTimeline ? 1 : 0));
    return sorted.slice(0, MAX_LANES).map((tlId) => ({ world: ws.name, tlId, tl: ws.timelines[tlId] }));
  }

  function laneHtml(lane: Lane): string {
    const cal = calendarOf(lane.tl);
    return `<div class="lk-lane" data-lane="${escapeHtml(lane.tlId)}">
      <div class="lk-lane__head">
        <b class="lk-lane__name">${escapeHtml(lane.tl.name)}</b>
        <span class="lk-lane__meta">${escapeHtml(lane.world)} · ${escapeHtml(cal.name || '默认历法')}</span>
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
    track.innerHTML = nodes;
  }

  function render(): void {
    if (!on) return;
    const lanes = pickLanes();
    if (!lanes.length) {
      host.innerHTML = `<div class="lk-parallel__empty">这个世界还没有时间线 —— 先建一条，再来并置。</div>`;
      return;
    }
    host.innerHTML = lanes.map(laneHtml).join('');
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
        return l.tl.nodes.map((n) => nodeEpoch(cal, n, table) / SEC_PER_YEAR);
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
