/** 灵框 · 手机远端桥（渲染进程这一侧，第一百七十四轮，2026-12-07）
 *
 *  手机在 `/api/say` 里说了一句 → 主进程转成 `remote:say` → **这里** 用桌面那份助手去跑
 *  （`runTurn` + 现成的工具表 + 现成的供应商配置 + 现成的写盘路径），跑的过程再流回手机上。
 *
 *  为什么绕这一圈而不是在服务端重写一套工具：`agent-tools.ts` 里那 20 多个动作全都长在
 *  `store` 上（读设定、查事件、改节点、写文件…），而 `store` 只活在渲染进程里。
 *  另写一套 = 第二套行为，迟早在"手机上删了、桌面却没删"这种地方分叉。
 *
 *  ⚠️ 不做的事：不打开面板、不抢焦点、不改当前选中条目 —— 手机说话不该打断电脑前正在干活的人。
 */

import { ensureAgentStore, isAgentRunning, pushAgentMessage, runTurn, type AgentRunHost } from './agent';
import type { Store } from '../store/store';
import type { ChatMsg } from './ai';

interface RemoteApi {
  onRemoteSay?: (cb: (msg: { id: string; text: string }) => void) => void;
  remoteEmit?: (payload: { id: string; event: string; data?: unknown }) => void;
}

/** 挂上桥。`store` 是桌面这份 store（和界面用的是同一个实例）。 */
export function mountRemoteBridge(store: Store): void {
  const api = (window as unknown as { lingkuangAPI?: RemoteApi }).lingkuangAPI;
  if (!api?.onRemoteSay || !api.remoteEmit) return;
  const emit = api.remoteEmit;

  api.onRemoteSay(async ({ id, text }) => {
    const say = (event: string, data?: unknown) => emit({ id, event, data });
    if (isAgentRunning()) {
      say('error', { message: '桌面上正好有一轮在跑 —— 等它说完再试' });
      say('done', {});
      return;
    }
    ensureAgentStore(store);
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
      say('done', {});
    }
  });
}
