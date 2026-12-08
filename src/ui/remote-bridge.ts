/** 灵框 · 手机远端桥（渲染进程这一侧，第一百七十四／一百七十八轮）
 *
 *  手机在 `/api/say` 里说了一句 → 主进程转成 `remote:say` → **这里** 用桌面那份助手去跑
 *  （`runTurn` + 现成的工具表 + 现成的供应商配置 + 现成的写盘路径），跑的过程再流回手机上。
 *
 *  第一百七十八轮加两件事：
 *   · **改了什么**：开跑前拍一份 `worldsets` 快照，跑完 diff 出增删改的清单发给手机；
 *   · **撤回这一轮**：按 diff 反向操作 —— 这一轮新建的走 `removeEntity` / `removeNode`
 *     （文件一起进回收站，不会下次回扫又冒出来），改过的把旧值填回去。
 *     这一轮里**有删除**就拒绝撤回：那些文件已经在 `.trash` 里，手机上没有"恢复"这条路。
 *
 *  ⚠️ 不做的事：不打开面板、不抢焦点、不改当前选中条目 —— 手机说话不该打断电脑前正在干活的人。
 */

import { ensureAgentStore, isAgentRunning, pushAgentMessage, runTurn, setAgentSession, type AgentRunHost } from './agent';
import { setNavigateHandler } from './agent-tools';
import { listSessions, createSession, renameSession } from './ai-sessions';
import { diffWorldsets, changeLabel } from './agent-diff';
import { applyRemoteItems, type RemoteApplyItem, type RemoteMapPatch } from './remote-apply';
import { removeEntity, removeNode } from '../store/actions';
import type { Store } from '../store/store';
import type { ChatMsg } from './ai';

interface RemoteApi {
  onRemoteSessions?: (cb: (msg: { id: string; op?: { kind: string; name?: string; id?: string } }) => void) => void;
  onRemoteSay?: (cb: (msg: { id: string; text: string; session?: string }) => void) => void;
  onRemoteUndo?: (cb: (msg: { id: string }) => void) => void;
  onRemoteApply?: (cb: (msg: { id: string; items: RemoteApplyItem[]; maps?: RemoteMapPatch[] }) => void) => void;
  remoteEmit?: (payload: { id: string; event: string; data?: unknown }) => void;
}

/** 最近几轮的"改之前"（手机能点的撤回就这几轮） */
const SNAP_MAX = 5;
const snapshots = new Map<string, unknown>();

export function mountRemoteBridge(store: Store): void {
  const api = (window as unknown as { lingkuangAPI?: RemoteApi }).lingkuangAPI;
  if (!api?.onRemoteSay || !api.remoteEmit) return;
  const emit = api.remoteEmit;

  api.onRemoteSay(async ({ id, text, session }) => {
    const say = (event: string, data?: unknown) => emit({ id, event, data });
    /* 第一百九十五轮：「带创作者去看」——工具在渲染进程跑，这里把它翻成手机能懂的 navigate 事件 */
    setNavigateHandler((t) => say('navigate', t));
    if (isAgentRunning()) {
      say('error', { message: '桌面上正好有一轮在跑 —— 等它说完再试' });
      say('done', {});
      return;
    }
    ensureAgentStore(store);
    /* 这一问跑在哪一格：手机选了就切过去，没选就回主会话 */
    try { setAgentSession(session || null); } catch (e) { /* 切不过去就跑主会话 */ }
    let before: unknown = null;
    try { before = JSON.parse(JSON.stringify(store.data.worldsets)); } catch { before = null; }
    const host: AgentRunHost = {
      box: null,
      note: (t, isErr) => say('note', { text: t, error: !!isErr }),
      rerender: () => {},
      push: (m: ChatMsg) => {
        pushAgentMessage(m);
        if (m.role === 'assistant' && String(m.content || '').trim()) say('msg', { text: m.content });
      },
      store,
    };
    try {
      await runTurn(text, host);
    } catch (e) {
      say('error', { message: e instanceof Error ? e.message : String(e) });
    } finally {
      setNavigateHandler(null);   /* 这一轮结束就摘掉，免得上一次的回调挂在这儿 */
      /* 改了什么：这一轮真动过数据才发 —— 纯聊天不该弹一张空卡 */
      try {
        const changes = diffWorldsets(before as never, store.data.worldsets as never);
        if (changes.length) {
          snapshots.set(id, before);
          while (snapshots.size > SNAP_MAX) {
            const oldest = snapshots.keys().next().value;
            if (oldest === undefined) break;
            snapshots.delete(oldest);
          }
          say('changes', { id, list: changes.map((c) => ({ text: changeLabel(c), action: c.action })) });
        }
      } catch (e) { /* 清单算不出来不影响这一轮已经干完的活 */ }
      say('done', {});
    }
  });

  /* 手机在对账里点「手机 → 电脑」：把那边改过的条目写到这边（第三百一十四轮）。
     走 store.update（= 一次撤销步），不碰文件 —— 落盘还是 src/main.ts 那套。 */
  api.onRemoteApply?.(({ id, items, maps }) => {
    try {
      const r = applyRemoteItems(store, Array.isArray(items) ? items : [], Array.isArray(maps) ? maps : []);
      emit({ id, event: 'applied', data: r });
    } catch (e) {
      emit({ id, event: 'apply-fail', data: { message: e instanceof Error ? e.message : String(e) } });
    }
  });

  api.onRemoteSessions?.(({ id, op }) => {    const emit2 = (data: unknown) => emit({ id, event: 'sessions', data });
    try {
      if (op && op.kind === 'new') {
        createSession(String(op.name || '新会话'), 'character');
        emit2({ ok: true, sessions: listSessions().map((x) => ({ id: x.id, name: x.name, count: (x.history || []).length, role: x.role })) });
        return;
      }
      if (op && op.kind === 'rename') {
        renameSession(String(op.id || ''), String(op.name || '').trim() || '未命名');
      }
      emit2({ ok: true, sessions: listSessions().map((x) => ({ id: x.id, name: x.name, count: (x.history || []).length, role: x.role })) });
    } catch (e) {
      emit2({ ok: false, error: e instanceof Error ? e.message : String(e), sessions: [] });
    }
  });

  api.onRemoteUndo?.(({ id }) => {
    const snap = snapshots.get(id);
    if (!snap) {
      emit({ id, event: 'undo-fail', data: { message: '这一轮没有可撤回的改动（或者已经太久了）' } });
      return;
    }
    const changes = diffWorldsets(snap as never, store.data.worldsets as never);
    if (changes.some((c) => c.action === 'removed')) {
      emit({ id, event: 'undo-fail', data: { message: '这一轮里有删除 —— 文件已经进了回收站，手机上撤不回来；去桌面回收站捞' } });
      return;
    }
    try {
      for (const c of changes) {
        if (c.action !== 'added' || !c.id) continue;
        if (c.kind === 'entity') removeEntity(store, c.id);
        else if (c.kind === 'node' && c.tlId) removeNode(store, c.tlId, c.id);
      }
      store.update((d) => { d.worldsets = JSON.parse(JSON.stringify(snap)); }, { undo: false, keepRedo: true });
      snapshots.delete(id);
      emit({ id, event: 'undone', data: {} });
    } catch (e) {
      emit({ id, event: 'undo-fail', data: { message: e instanceof Error ? e.message : String(e) } });
    }
  });
}
