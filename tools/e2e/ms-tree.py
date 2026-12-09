# -*- coding: utf-8 -*-
"""会话树 v3 守卫（第三百六十轮）：显式 path

验的是「不管怎么操作，消息都不该凭空消失或重复」：
  ① 发四轮 → path = 4，没有翻页器
  ② 重新生成最后一条 → 有 <1/2>，旧回答还在（切回去能看到）
  ③ 深层分支：a1 后面接着聊过，重新生成 a1 再切回来 → 后面几条还在
  ④ 删一轮 → path 截断到那一轮之前
  ⑤ 压缩 → path 前 n 条没了，剩下的节点都还走得到
  ⑥ 老数据（v2 数组）当空会话处理，不崩、不影响别的会话
"""
import json, os, sys
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8791/mobile.html"
CHROME = r"C:\Users\cynyf\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe"

STATE = {"ok": True, "generatedAt": 1, "worlds": [{"name": "第一世界", "entries": [], "maps": []}]}
out = {"ok": True, "steps": [], "errors": []}


def step(name, data, expect=None):
    rec = {"step": name, "data": data}
    if expect is not None:
        ok = expect(data)
        rec["pass"] = bool(ok)
        if not ok:
            out["ok"] = False
    out["steps"].append(rec)


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, executable_path=CHROME)
        ctx = b.new_context(**p.devices["iPhone 13"])
        page = ctx.new_page()
        page.on("pageerror", lambda e: out["errors"].append("pageerror: " + str(e)))
        page.on("console", lambda m: out["errors"].append("console." + m.type + ": " + m.text) if m.type == "error" else None)

        page.route("**/api/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=json.dumps(STATE, ensure_ascii=False)))

        n = {"i": 0}
        LONG_ANSWER = ("第一世界的民用历是 370 日，四旬月；第二世界没有闰年，一年 360 日。"
                       "两边换算不能拿固定步长累加，得走 toEpoch / fromEpoch。" * 6)

        def on_chat(route, req):
            n["i"] += 1
            body = json.loads(req.post_data or "{}")
            last = ""
            for m in body.get("messages", []):
                if m.get("role") == "user":
                    c = m.get("content")
                    last = c if isinstance(c, str) else json.dumps(c, ensure_ascii=False)
            # 带「长答案」的问句给一个明显超过一屏的回答（验"生成完落到第一行"）
            content = LONG_ANSWER if "长答案" in last else "回答%d（%d 字）" % (n["i"], 20 + n["i"])
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"choices": [{"message": {"content": content}}]}, ensure_ascii=False))
        page.route("**/chat/completions", on_chat)

        ctx.add_init_script("""
          try {
            localStorage.setItem('lk-token', 'guard');
            localStorage.setItem('lk-ai-cfg', JSON.stringify({
              provider: 'custom', baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'sk-guard', model: 'deepseek-chat' }));
          } catch (e) {}
        """)
        page.goto(URL, wait_until="networkidle")
        page.wait_for_function("() => !!window.__lkMs", timeout=20000)
        page.wait_for_timeout(600)

        page.evaluate("""() => {
          window.__lkMs.clear();
          const c = document.getElementById('chat');
          if (c) c.classList.add('is-on');
        }""")

        def push(role, text):
            page.evaluate("([r, t]) => window.__lkMs.push(r, t)", [role, text])

        def snapshot():
            return page.evaluate("""() => {
              const t = window.__lkMs.tree();
              return { n: t.path.length, path: t.path,
                roles: t.path.map((id) => t.nodes[id].role),
                texts: t.path.map((id) => t.nodes[id].content),
                nodes: Object.keys(t.nodes).length,
                pager: [...document.querySelectorAll('#msgs .pager .pager__n')].map((e) => e.textContent),
                ai: [...document.querySelectorAll('#msgs .msg.is-ai')].map((e) => e.textContent.trim().slice(0, 12)) };
            }""")

        # ① 四轮 + 无翻页器
        for r, t in [("user", "问一"), ("assistant", "答一"), ("user", "问二"), ("assistant", "答二")]:
            push(r, t)
        page.evaluate("() => window.__lkMs.paint()")
        s = snapshot()
        step("① 发四轮", {k: s[k] for k in ("n", "roles", "pager", "nodes")},
             lambda d: d["n"] == 4 and d["roles"] == ["user", "assistant", "user", "assistant"]
             and d["pager"] == [] and d["nodes"] == 4)

        # ② 重新生成最后一条（走真的 UI 按钮 → doRegenerate → msHistPush）
        page.evaluate("""() => {
          const rows = [...document.querySelectorAll('#msgs .mfoot')];
          rows[rows.length - 1].querySelector('[data-act="regen"]').click();
        }""")
        page.wait_for_function("() => document.querySelectorAll('#msgs .pager').length > 0", timeout=20000)
        page.wait_for_timeout(400)
        s = snapshot()
        step("② 重新生成", {"n": s["n"], "pager": s["pager"], "ai": s["ai"], "nodes": s["nodes"]},
             lambda d: d["n"] == 4 and d["pager"] == ["2/2"] and d["nodes"] == 5)

        # ②b 切回第一版：旧回答要回来，问二/答二 不能丢
        page.evaluate("""() => document.querySelector('#msgs .pager__b[data-pager="-1"]').click()""")
        page.wait_for_timeout(500)
        s = snapshot()
        step("②b 切回上一版", {"n": s["n"], "pager": s["pager"], "ai": s["ai"]},
             lambda d: d["n"] == 4 and d["pager"] == ["1/2"] and d["ai"] == ["答一", "答二"])

        # ③ 深层分支：接着聊两轮，再重新生成**第一条**回答，然后切回去 —— 底下几条必须还在
        push("user", "问三")
        push("assistant", "答三")
        page.evaluate("() => window.__lkMs.paint()")
        page.evaluate("""() => {
          const first = [...document.querySelectorAll('#msgs .mfoot')].find(
            (f) => f.querySelector('[data-act="regen"]'));
          first.querySelector('[data-act="regen"]').click();
        }""")
        page.wait_for_function("() => window.__lkMs.tree().path.length === 2", timeout=20000)
        page.wait_for_timeout(500)
        s = snapshot()
        step("③ 重新生成第一条", {"n": s["n"], "pager": s["pager"], "texts": s["texts"]},
             lambda d: d["n"] == 2 and d["pager"] == ["2/2"])

        page.evaluate("""() => document.querySelector('#msgs .pager__b[data-pager="-1"]').click()""")
        page.wait_for_timeout(600)
        s = snapshot()
        step("③b 切回原分支（底下消息还在）",
             {"n": s["n"], "roles": s["roles"], "texts": s["texts"], "pager": s["pager"]},
             lambda d: d["n"] == 6 and d["roles"] == ["user", "assistant", "user", "assistant", "user", "assistant"])

        # ④ 删一轮：删掉「问三」这一轮 → path 回到 4，节点也变少
        page.evaluate("""() => {
          const t = window.__lkMs.tree();
          const u3 = t.path[4];
          window.__lkMs.del(u3, false);
          window.__lkMs.paint();
        }""")
        page.wait_for_timeout(300)
        s = snapshot()
        step("④ 删一轮", {"n": s["n"], "nodes": s["nodes"], "texts": s["texts"]},
             lambda d: d["n"] == 4 and d["texts"][-1].startswith("答二"))

        # ⑤ 压缩：再推 8 条，砍掉前 6 条
        for i in range(4):
            push("user", "垫%d" % i)
            push("assistant", "垫答%d" % i)
        page.evaluate("() => window.__lkMs.dropHead(6)")
        page.evaluate("() => window.__lkMs.paint()")
        page.wait_for_timeout(300)
        s = snapshot()
        reach = page.evaluate("""() => {
          const t = window.__lkMs.tree();
          const seen = new Set(); const walk = (id) => { if (seen.has(id) || !t.nodes[id]) return;
            seen.add(id); Object.values(t.nodes).forEach((n) => { if (n.parent === id) walk(n.id); }); };
          t.path.forEach(walk);
          return Object.keys(t.nodes).length - seen.size;
        }""")
        step("⑤ 压缩", {"n": s["n"], "nodes": s["nodes"], "unreachable": reach,
                      "firstParent": page.evaluate("() => { const t = window.__lkMs.tree(); return t.nodes[t.path[0]].parent; }")},
             lambda d: d["n"] == 6 and d["unreachable"] == 0 and d["firstParent"] is None)

        # ⑥ 老数据不崩：塞一份 v2 数组和一份垃圾进别的会话，重开页面
        page.evaluate("""() => {
          const raw = JSON.parse(localStorage.getItem('lk-m-hist') || '{}');
          const keep = Object.keys(raw)[0];
          raw['m-legacy'] = [{ role: 'user', content: '老数据' }, { role: 'assistant', content: '老回答' }];
          raw['m-junk'] = { v: 2, nodes: {}, rootId: null, leafId: null };
          localStorage.setItem('lk-m-hist', JSON.stringify(raw));
          localStorage.setItem('lk-session', keep);
        }""")
        page.reload(wait_until="networkidle")
        page.wait_for_function("() => !!window.__lkMs", timeout=20000)
        page.wait_for_timeout(700)
        page.evaluate("() => window.__lkMs.paint()")
        page.wait_for_timeout(300)
        s = snapshot()
        step("⑥ 老数据当空会话", {"n": s["n"], "rendered": page.evaluate("() => document.querySelectorAll('#msgs .msg').length")},
             lambda d: d["n"] == 6 and d["rendered"] == 6)

        # ⑦ 真发两轮（输入框 + 发送按钮）：一轮只能落一条回答
        #    （第三百六十一轮前 `say()` 的 finally 又 push 了一次，
        #     导致每轮结尾多一条一模一样的 assistant —— 于是「重新生成」看起来错位）
        page.evaluate("() => window.__lkMs.clear()")

        def ui_send(text, expect):
            page.evaluate("""(t) => { const i = document.getElementById('say');
                i.value = t; i.dispatchEvent(new Event('input', { bubbles: true }));
                document.getElementById('send').click(); }""", text)
            page.wait_for_function("() => window.__lkMs.tree().path.length === %d" % expect, timeout=30000)
            page.wait_for_timeout(300)

        ui_send("第一问", 2)
        ui_send("第二问", 4)
        s = snapshot()
        step("⑦ 一轮只落一条回答", {"n": s["n"], "roles": s["roles"], "nodes": s["nodes"]},
             lambda d: d["n"] == 4 and d["roles"] == ["user", "assistant", "user", "assistant"] and d["nodes"] == 4)

        # ⑦b 重新生成最后一条：旧回答变成兄弟（在 nodes 里、不在 path 上），新回答 2/2
        page.evaluate("""() => { const rows = [...document.querySelectorAll('#msgs .mfoot')];
            rows[rows.length - 1].querySelector('[data-act="regen"]').click(); }""")
        page.wait_for_function("() => document.querySelectorAll('#msgs .pager').length > 0", timeout=30000)
        page.wait_for_timeout(500)
        s = snapshot()
        step("⑦b 最后一条重新生成：旧回答退成兄弟", {"n": s["n"], "pager": s["pager"], "nodes": s["nodes"],
                                              "ai": s["ai"]},
             lambda d: d["n"] == 4 and d["pager"] == ["2/2"] and d["nodes"] == 5 and len(d["ai"]) == 2)

        # ⑧ 改一条自己发过的消息（分叉的另一半）：改完自动重答，旧提问退成兄弟
        page.evaluate("() => window.__lkMs.clear()")
        ui_send("第一问", 2)
        ui_send("第二问", 4)
        opened = page.evaluate("""() => {
          const t = window.__lkMs.tree();
          const want = t.path.find((id) => t.nodes[id].role === 'user' && t.nodes[id].content === '第二问');
          const f = [...document.querySelectorAll('#msgs .mfoot')].find(
            (x) => x.querySelector('[data-act="edit"]') && x.querySelector('[data-act="edit"]').dataset.nid === want);
          if (!f) return false;
          f.querySelector('[data-act="edit"]').click();
          return true;
        }""")
        page.wait_for_selector('.dlg.is-on #dlgTa', timeout=8000)
        prefilled = page.evaluate("() => document.getElementById('dlgTa').value")
        page.fill('#dlgTa', '第二问改')
        page.click('.dlg.is-on [data-yes]')
        page.wait_for_function(
            "() => { const t = window.__lkMs.tree();"
            " return t.path.length === 4 && t.nodes[t.path[2]] && t.nodes[t.path[2]].content === '第二问改'; }",
            timeout=30000)
        page.wait_for_timeout(500)
        s = snapshot()
        step("⑧ 改一条消息（旧提问退成兄弟）",
             {"opened": opened, "prefilled": prefilled, "n": s["n"], "texts": s["texts"],
              "pager": s["pager"], "nodes": s["nodes"]},
             lambda d: d["opened"] and d["prefilled"] == "第二问" and d["n"] == 4
             and d["texts"][2] == "第二问改" and d["pager"] == ["2/2"] and d["nodes"] == 6)

        # ⑧b 切回改之前那一版：老提问 + 老回答整段回来
        page.evaluate("""() => document.querySelector('#msgs .pager__b[data-pager="-1"]').click()""")
        page.wait_for_timeout(700)
        s = snapshot()
        step("⑧b 切回旧版提问", {"n": s["n"], "roles": s["roles"], "texts": s["texts"]},
             lambda d: d["n"] == 4 and d["roles"] == ["user", "assistant", "user", "assistant"]
             and d["texts"][2] == "第二问")

        # ⑨ 点翻页键时，「按的那一排」必须原地不动（第三百六十五轮）
        #    构造：先聊 6 轮 → 重新生成第 3 个回答（后面整段进兄弟分支）
        #         → 再聊 4 轮（给新分支也长出尾巴）→ 这时两条分支长度接近，不会撞到滚动边界。
        page.evaluate("() => window.__lkMs.clear()")
        long_text = "这一段比较长，用来把列表撑到需要滚动。" * 6
        for i in range(6):
            page.evaluate("([r, t]) => window.__lkMs.push(r, t)", ["user", "问%d" % (i + 1)])
            page.evaluate("([r, t]) => window.__lkMs.push(r, t)", ["assistant", long_text + "答%d" % (i + 1)])
        page.evaluate("() => window.__lkMs.paint()")
        page.wait_for_timeout(300)
        page.evaluate("""() => {
          const t = window.__lkMs.tree();
          const want = t.nodes[t.path[5]].id;      /* 答三 */
          const foots = [...document.querySelectorAll('#msgs .mfoot')];
          const f = foots.find((x) => { const b = x.querySelector('[data-act="regen"]');
            return b && b.dataset.nid === want; });
          f.querySelector('[data-act="regen"]').click();
        }""")
        page.wait_for_function("() => document.querySelectorAll('#msgs .pager').length > 0", timeout=30000)
        page.wait_for_timeout(600)
        for i in range(4):
            page.evaluate("([r, t]) => window.__lkMs.push(r, t)", ["user", "后续问%d" % (i + 1)])
            page.evaluate("([r, t]) => window.__lkMs.push(r, t)", ["assistant", long_text + "后续答%d" % (i + 1)])
        page.evaluate("() => window.__lkMs.paint()")
        page.wait_for_timeout(300)

        # 把「答三」那排图标滚到离视口顶 320px 的位置，记下它的位置，然后点 ‹
        before_pin = page.evaluate("""() => {
          const t = window.__lkMs.tree();
          const want = t.nodes[t.path[5]].id;
          const box = document.getElementById('msgs');
          const msg = document.querySelector(`.msg[data-nid="${want}"]`);
          const foot = msg.nextElementSibling;
          const bt = box.getBoundingClientRect().top;
          box.scrollTop += (foot.getBoundingClientRect().top - bt) - 320;
          return { nid: want, y: foot.getBoundingClientRect().top - bt,
                   scrollTop: box.scrollTop, scrollable: box.scrollHeight - box.clientHeight };
        }""")
        page.wait_for_timeout(200)
        before_pin = page.evaluate("""(nid) => {
          const box = document.getElementById('msgs');
          const foot = document.querySelector(`.msg[data-nid="${nid}"]`).nextElementSibling;
          return { y: foot.getBoundingClientRect().top - box.getBoundingClientRect().top,
                   nid };
        }""", before_pin["nid"])
        page.evaluate("""(nid) => {
          const foot = document.querySelector(`.msg[data-nid="${nid}"]`).nextElementSibling;
          foot.querySelector('.pager__b[data-pager="-1"]').click();
        }""", before_pin["nid"])
        page.wait_for_timeout(700)
        after_pin = page.evaluate("""(oldNid) => {
          const t = window.__lkMs.tree();
          const box = document.getElementById('msgs');
          const now = t.nodes[t.path[5]];              /* 切过去以后同一格是谁 */
          const msg = document.querySelector(`.msg[data-nid="${now.id}"]`);
          const foot = msg && msg.nextElementSibling;
          return { movedTo: now.id, sameSlot: now.id !== oldNid, pager: [...document.querySelectorAll('#msgs .pager__n')].map((e) => e.textContent),
                   y: foot ? foot.getBoundingClientRect().top - box.getBoundingClientRect().top : null };
        }""", before_pin["nid"])
        step("⑨ 点翻页键后那排图标原地不动",
             {"before": before_pin["y"], "after": after_pin["y"],
              "delta": round(after_pin["y"] - before_pin["y"], 1) if after_pin["y"] is not None else None,
              "sameSlot": after_pin["sameSlot"], "pager": after_pin["pager"]},
             lambda d: d["sameSlot"] and d["delta"] is not None and abs(d["delta"]) <= 2)

        # ⑩ 生成完落到「这条回答的第一行」（长回答不用再手动往回滚）
        page.evaluate("() => window.__lkMs.clear()")
        page.evaluate("""() => { const i = document.getElementById('say');
          i.value = '长答案：说说明细'; i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('send').click(); }""")
        page.wait_for_function("() => window.__lkMs.tree().path.length === 2", timeout=30000)
        page.wait_for_timeout(700)
        settle = page.evaluate("""() => {
          const t = window.__lkMs.tree();
          const box = document.getElementById('msgs');
          const el = document.querySelector(`.msg[data-nid="${t.path[1]}"]`);
          const bt = box.getBoundingClientRect().top;
          return { offset: Math.round(el.getBoundingClientRect().top - bt),
                   tall: el.getBoundingClientRect().height > box.clientHeight * 0.6,
                   atBottom: Math.abs(box.scrollTop + box.clientHeight - box.scrollHeight) < 20,
                   h: Math.round(el.getBoundingClientRect().height), view: box.clientHeight };
        }""")
        step("⑩ 生成完落在回答第一行（不是压在最底）",
             settle, lambda d: d["tall"] and abs(d["offset"] - 10) <= 30 and not d["atBottom"])

        # ⑪ 流式时用户自己往上翻：生成完不许把他拽回来
        page.evaluate("""() => { const i = document.getElementById('say');
          i.value = '长答案：再来一遍'; i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('send').click(); }""")
        page.wait_for_timeout(500)
        flipped = page.evaluate("""() => { const box = document.getElementById('msgs');
          box.scrollTop = Math.max(0, box.scrollTop - 260); return box.scrollTop; }""")
        page.wait_for_function("() => window.__lkMs.tree().path.length === 4", timeout=30000)
        page.wait_for_timeout(700)
        after_flip = page.evaluate("""() => { const box = document.getElementById('msgs');
          return { top: box.scrollTop,
                   atBottom: Math.abs(box.scrollTop + box.clientHeight - box.scrollHeight) < 20 }; }""")
        step("⑪ 流式时往上翻过：生成完不抢视角",
             {"flipped": flipped, "after": after_flip["top"],
              "moved": round(after_flip["top"] - flipped, 1), "atBottom": after_flip["atBottom"]},
             lambda d: abs(d["moved"]) <= 80 and not d["atBottom"])

        # ⑫ 长按弹自绘菜单（第三百七十轮：打包成 app 后没有原生菜单可让，自绘才是正解）
        # ⚠️ 前面几步可能把 AI 抽屉关了 —— 抽屉关着时气泡在屏幕外（x 会跑到 600+），
        #    鼠标点过去落在别处，长按自然没反应。先确保抽屉开着。
        page.evaluate("""() => {
          window.__lkMs.clear();
          document.getElementById('chat')?.classList.add('is-on');
          document.getElementById('msgs').scrollTop = 0;
        }""")
        for r, t in [("user", "长按我"), ("assistant", "好的，长按能弹菜单")]:
            page.evaluate("([r, t]) => window.__lkMs.push(r, t)", [r, t])
        page.evaluate("() => window.__lkMs.paint()")
        page.wait_for_timeout(300)
        # ⚠️ 先滚到顶再长按：前面几步把列表滚到过下面，第一条可能在视口外
        page.evaluate("(box) => { document.getElementById('msgs').scrollTop = 0; }", None)
        page.wait_for_timeout(150)
        rect = page.evaluate("""() => { const m = document.querySelector('#msgs .msg[data-nid]');
          const r = m.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height, vh: window.innerHeight }; }""")
        page.mouse.move(rect["x"] + min(30, rect["w"] / 2), rect["y"] + min(14, rect["h"] / 2))
        page.mouse.down()
        page.wait_for_timeout(700)          # 长按阈值 480ms
        page.mouse.up()
        page.wait_for_timeout(250)
        menu = page.evaluate("""() => { const m = document.querySelector('.mmenu');
          return m ? { items: [...m.querySelectorAll('button')].map((b) => b.textContent.trim()),
                       visible: getComputedStyle(m).opacity !== '0' } : null; }""")
        step("⑫ 长按弹出自己画的菜单", {"rect": rect, "menu": menu},
             lambda d: d["menu"] is not None and d["menu"]["visible"] and "复制" in d["menu"]["items"]
             and "选择文本" in d["menu"]["items"] and len(d["menu"]["items"]) >= 3)

        # ⑫b 点「复制」：菜单自己收掉（不能一直挂在屏幕上）
        page.evaluate("""() => { const b = document.querySelector('.mmenu [data-act="copy"]'); if (b) b.click(); }""")
        page.wait_for_timeout(500)
        step("⑫b 点完菜单自己收",
             {"left": page.evaluate("() => document.querySelectorAll('.mmenu').length")},
             lambda d: d["left"] == 0)

        b.close()


if __name__ == "__main__":
    from _serve import ensure_server, stop_server
    _srv = ensure_server()
    try:
        main()
    finally:
        stop_server(_srv)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    sys.exit(0 if out["ok"] else 1)
