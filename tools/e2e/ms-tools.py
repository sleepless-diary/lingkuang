# -*- coding: utf-8 -*-
"""手机端 AI 工具的守卫：工具调用写成文本时，到底有没有真的执行。

背景（第三百八十七轮，用户 2026-12-10 实测被坑）：deepseek-flash 有时不用原生 tool_calls，
而是把调用写成文本。解析器认不全 ⇒ 那一轮被当成"最终回答"，文本再被剥干净，
用户看到「已写入」，库里一个字没动。

这一组要钉两件事：
  ① 五种文本格式都能解析出 {name, args}（裸文本不能误判）；
  ② 走完整对话流程时，**文本形式的写调用也会真的落盘**（读回来能看到、刷新后还在）。
"""
import json
import sys

from playwright.sync_api import sync_playwright

from _serve import ensure_server, stop_server

URL = "http://127.0.0.1:8791/mobile.html"
CHROME = r"C:\Users\cynyf\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe"
PATH = "第一世界/_设定/设定/星之国.md"
STATE = {"ok": True, "generatedAt": 1, "worlds": [{"name": "第一世界", "entries": [
    {"id": "e1", "name": "星之国", "kind": "entity", "type": "设定",
     "text": "原样正文一", "path": PATH}], "maps": []}]}

import struct

_w, _h = 4, 2
_heights = [100, 200, -50, 300, 400, -600, 700, 50]
_prov = [0, 0, 255, 1, 2, 255, 1, 0]
FIELD_BUF = (b"LKFIELD1" + struct.pack("<II", _w, _h) + struct.pack("<f", 1000.0)
             + struct.pack("<8h", *_heights) + bytes(_prov))

FORMATS = {
    "xml": '<tool-call><name>read</name><arguments><path>%s</path></arguments></tool-call>' % PATH,
    "json_in_tag": '<tool-call>{"name":"set_doc","arguments":{"path":"a.md","text":"新"}}</tool-call>',
    "fenced": '我改一下：\n```json\n{"name":"append_doc","arguments":{"path":"a.md","text":"追加"}}\n```',
    "bare": '{"name":"read","arguments":{"path":"%s"}}' % PATH,
    "dsml": '<||DSML||invoke name="children"><||DSML||parameter name="path" string="true">元设定</||DSML||parameter></||DSML||invoke>',
    "native_string": '{"function":{"name":"search","arguments":"{\\"q\\":\\"教育\\"}"}}',
}

results = []


def step(name, ok, detail=""):
    results.append({"step": name, "pass": bool(ok), "detail": detail})
    print(("PASS " if ok else "FAIL ") + name + (("  " + detail) if detail else ""))


def main():
    srv = ensure_server()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(headless=True, executable_path=CHROME)
            ctx = b.new_context(**p.devices["iPhone 13"])
            page = ctx.new_page()
            page.route("**/api/**", lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=json.dumps(STATE, ensure_ascii=False)))
            page.route("**/api/map-field", lambda r: r.fulfill(
                status=200, content_type="application/octet-stream", body=FIELD_BUF))
            calls = {"n": 0}

            def chat(route, req):
                calls["n"] += 1
                if calls["n"] == 1:
                    msg = {"content": '<tool-call>{"name":"append_doc","arguments":'
                                      '{"path":"%s","text":"边界模糊（文本形式调用）"}}</tool-call>' % PATH}
                else:
                    msg = {"content": "已经补进去了。"}
                route.fulfill(status=200, content_type="application/json",
                              body=json.dumps({"choices": [{"message": msg}]}, ensure_ascii=False))

            page.route("**/chat/completions", chat)
            ctx.add_init_script(
                "try{localStorage.setItem('lk-token','m');"
                "localStorage.setItem('lk-ai-cfg', JSON.stringify({provider:'deepseek',"
                "baseUrl:'https://api.deepseek.com/v1',apiKey:'sk-t',model:'deepseek-chat'}));}catch(e){}")
            page.goto(URL, wait_until="networkidle")
            page.wait_for_function("() => !!window.__lkMs", timeout=20000)
            page.wait_for_timeout(400)

            # ① 解析格式
            parsed = page.evaluate(
                "(fs) => { const o = {}; for (const k in fs) o[k] = window.__lkParseCalls(fs[k]); return o; }",
                FORMATS)
            for key, want in (("xml", "read"), ("json_in_tag", "set_doc"), ("fenced", "append_doc"),
                              ("bare", "read"), ("dsml", "children"), ("native_string", "search")):
                got = parsed.get(key) or []
                step("①-" + key + " 解析出 " + want, got and got[0].get("name") == want, str(got)[:60])
            step("①-普通文本不误判", page.evaluate("() => window.__lkParseCalls('就是一段普通回答，没有调用。')") == [],
                 "")

            # ①c js 沙箱 + map_export（第三百九十轮：AI 要能在本地算数据）
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '原样正文一' })", PATH)
            jsr = page.evaluate("() => window.__lkRunTool('js', { code: 'const xs=[1,2,3], ys=[2,4,6]; let s=0; for(let i=0;i<3;i++) s+=xs[i]+ys[i]; out={sum:s, mean:s/6};' })")
            step("①c-js 能算数并返回 out", "sum" in jsr and "18" in jsr, jsr[:50])
            to = page.evaluate("() => window.__lkRunTool('js', { code: 'while(true){}' })")
            step("①c-js 死循环 4 秒超时", "超时" in to, to[:40])
            nb = page.evaluate("() => window.__lkRunTool('js', { code: 'fetch(\"http://x\")' })")
            step("①c-js 沙箱里没有网络", "没有网络" in nb, nb[:40])

            # ①d 原始高程场：field_load 拉下来，js 能直接读
            fl = page.evaluate("() => window.__lkRunTool('field_load', {})")
            step("①d-field_load 拉到 4×2 场", "4×2" in fl and "8 个格点" in fl, fl[:50])
            fjs = page.evaluate("() => window.__lkRunTool('js', { code: 'let land=0,maxv=-99999; for(let i=0;i<field.heights.length;i++){const v=field.heights[i]; if(v>0) land++; if(v>maxv) maxv=v;} out={w:field.w,h:field.h,land,maxv};' })")
            step("①d-js 读 field 算出陆地 6 格 / 最高 700", '"land":6' in fjs and '"maxv":700' in fjs, fjs[:60])

            # ② 文本形式的写调用要真的落盘
            page.evaluate("() => document.getElementById('chat')?.classList.remove('is-on')")
            page.wait_for_timeout(200)
            page.locator('.tabs button[data-tab="lab"]').click()
            page.wait_for_timeout(400)
            page.locator('.labrow', has_text="设置").first.click()
            page.wait_for_timeout(900)
            page.evaluate("() => { const b = document.getElementById('reconDown'); if (b) b.click(); }")
            page.wait_for_timeout(200)
            page.evaluate("() => { const b = document.getElementById('reconDown'); if (b) b.click(); }")
            page.wait_for_timeout(1200)
            page.evaluate("() => document.getElementById('cfg')?.classList.remove('is-on')")
            page.wait_for_timeout(300)
            page.evaluate("() => document.getElementById('chat')?.classList.add('is-on')")
            page.wait_for_timeout(300)
            # ①b edit_doc：改一小段（不用整篇重写）
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '第一节。中间那句要改的话。第三节。' })", PATH)
            page.evaluate("(p) => window.__lkRunTool('edit_doc', { path: p, old: '中间那句要改的话', new: '改过的句子' })", PATH)
            after = page.evaluate("(p) => window.__lkRunTool('read', { path: p })", PATH)
            step("①b-edit_doc 精确替换", "改过的句子" in after and "中间那句要改的话" not in after,
                 after.replace("\n", " ")[:50])
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '重复句。重复句。' })", PATH)
            dup = page.evaluate("(p) => window.__lkRunTool('edit_doc', { path: p, old: '重复句', new: 'X' })", PATH)
            step("①b-原文不唯一时拒绝", "出现" in dup, dup[:40])
            miss = page.evaluate("(p) => window.__lkRunTool('edit_doc', { path: p, old: '正文里根本没有这句', new: 'X' })", PATH)
            step("①b-找不到原文时给提示", "没找到" in miss, miss[:40])
            page.evaluate("(p) => window.__lkRunTool('set_doc', { path: p, text: '原样正文一' })", PATH)

            page.evaluate("""() => { const i = document.getElementById('say'); i.value = '把星之国补上边界模糊那节';
              i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('send').click(); }""")
            page.wait_for_timeout(6000)
            text = page.evaluate("(p) => window.__lkRunTool('read', { path: p })", PATH)
            step("②-文本形式的 append_doc 真的写进去了", "边界模糊（文本形式调用）" in text, text.replace("\n", " ")[:60])
            step("②-两轮就收尾（没有无限纠错）", calls["n"] == 2, f"turns={calls['n']}")

            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => !!window.__lkMs", timeout=20000)
            page.wait_for_timeout(1200)
            text2 = page.evaluate("(p) => window.__lkRunTool('read', { path: p })", PATH)
            step("②-刷新后还在（落盘了）", "边界模糊（文本形式调用）" in text2, "")
            b.close()
    finally:
        stop_server(srv)

    ok = all(r["pass"] for r in results)
    print(json.dumps({"ok": ok, "results": results}, ensure_ascii=False, indent=1))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
