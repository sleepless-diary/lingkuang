# -*- coding: utf-8 -*-
"""动效守卫：流式末尾的「渐亮 + 上浮」、图标行首次出现的弹入（第三百六十三轮）

验法照 docs/MOTION-2026-12-08.md §六：**逐帧采样**，不看单张截图。
"""
import json, os
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8791/mobile.html"
CHROME = r"C:\Users\cynyf\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe"
STATE = {"ok": True, "generatedAt": 1, "worlds": [{"name": "第一世界", "entries": [], "maps": []}]}
LONG = "第一世界的民用历是 370 日，四旬月；第二世界没有闰年，一年 360 日。" * 6
out = {"ok": True, "steps": []}


def step(name, data, expect):
    ok = bool(expect(data))
    out["steps"].append({"step": name, "data": data, "pass": ok})
    if not ok:
        out["ok"] = False


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, executable_path=CHROME)
        ctx = b.new_context(**p.devices["iPhone 13"])
        page = ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.route("**/api/**", lambda r: r.fulfill(status=200, content_type="application/json",
                                                    body=json.dumps(STATE, ensure_ascii=False)))
        page.route("**/chat/completions", lambda r: r.fulfill(status=200, content_type="application/json",
            body=json.dumps({"choices": [{"message": {"content": LONG}}]}, ensure_ascii=False)))
        ctx.add_init_script("""try { localStorage.setItem('lk-token','motion');
          localStorage.setItem('lk-ai-cfg', JSON.stringify({provider:'custom',
            baseUrl:'https://api.deepseek.com/v1', apiKey:'sk', model:'deepseek-chat'})); } catch (e) {}""")
        page.goto(URL, wait_until="networkidle")
        page.wait_for_function("() => !!window.__lkMs", timeout=20000)
        page.evaluate("""() => { window.__lkMs.clear();
          document.getElementById('chat')?.classList.add('is-on'); }""")

        # 逐帧采样：只记「有 .lk-tip 的那些帧」
        page.evaluate("""() => {
          window.__probe = [];
          const loop = () => {
            const t = document.querySelector('.lk-tip');
            if (t) {
              const cs = getComputedStyle(t);
              window.__probe.push([cs.opacity, cs.transform, t.textContent.length]);
            }
            if (window.__probe.length < 500) requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        }""")
        page.evaluate("""() => { const i = document.getElementById('say');
          i.value = '说说两个世界的历法差别';
          i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('send').click(); }""")
        page.wait_for_function("() => window.__lkMs.tree().path.length === 2", timeout=30000)
        page.wait_for_timeout(600)

        probe = page.evaluate("() => window.__probe")
        ops = sorted({round(float(x[0]), 2) for x in probe})
        trs = sorted({x[1] for x in probe if x[1] and x[1] != 'none'})
        lens = [x[2] for x in probe]
        step("① 流式尾部有逐帧渐亮", {"frames": len(probe), "opacities": ops[:8], "nOpac": len(ops),
                                "transforms": len(trs), "tipLens": sorted(set(lens))},
             lambda d: d["frames"] >= 8 and d["nOpac"] >= 5 and d["transforms"] >= 5)

        # 完成后不应残留 .lk-tip，且新回答的图标行带 is-enter（首次出现弹入）
        step("② 完成后没有残留 .lk-tip",
             {"tips": page.evaluate("() => document.querySelectorAll('.lk-tip').length")},
             lambda d: d["tips"] == 0)

        page.wait_for_function(
            "() => document.querySelectorAll('#msgs .mfoot.is-enter').length >= 1", timeout=5000)
        step("③ 新消息的图标行首次出现带 is-enter",
             {"enter": page.evaluate("() => document.querySelectorAll('#msgs .mfoot.is-enter').length"),
              "feet": page.evaluate("() => document.querySelectorAll('#msgs .mfoot').length")},
             lambda d: d["enter"] == 2 and d["feet"] == 2)   # 用户 + 回答，两条都是新的

        # 再发一轮 → 只有新的那两条播，老的不重播
        page.evaluate("""() => { const i = document.getElementById('say');
          i.value = '那第三世界呢'; i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('send').click(); }""")
        page.wait_for_function("() => window.__lkMs.tree().path.length === 4", timeout=30000)
        page.wait_for_timeout(600)
        step("④ 老的图标行不重播（只有新两条带 is-enter）",
             {"enter": page.evaluate("() => document.querySelectorAll('#msgs .mfoot.is-enter').length"),
              "feet": page.evaluate("() => document.querySelectorAll('#msgs .mfoot').length")},
             lambda d: d["enter"] == 2 and d["feet"] == 4)

        # 切分支：重画历史时老的不该重播（靠「刚到的」时间窗）
        page.evaluate("""() => { const rows = [...document.querySelectorAll('#msgs .mfoot')];
            rows[rows.length - 1].querySelector('[data-act="regen"]').click(); }""")
        page.wait_for_function("() => document.querySelectorAll('#msgs .pager').length > 0", timeout=30000)
        page.wait_for_timeout(700)
        step("⑤ 重新生成后：新回答的图标行播一次，老的（第一轮）补播一次、第三轮没在画面上",
             {"enter": page.evaluate("() => document.querySelectorAll('#msgs .mfoot.is-enter').length"),
              "feet": page.evaluate("() => document.querySelectorAll('#msgs .mfoot').length"),
              "pager": page.evaluate("() => [...document.querySelectorAll('#msgs .pager__n')].map((e) => e.textContent)")},
             lambda d: 1 <= d["enter"] <= 2 and d["feet"] == 4 and d["pager"] == ["2/2"])

        out["errors"] = errs
        b.close()


if __name__ == "__main__":
    main()
    print(json.dumps(out, ensure_ascii=False, indent=1))
    import sys
    sys.exit(0 if out["ok"] else 1)
