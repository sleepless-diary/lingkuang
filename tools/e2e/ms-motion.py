# -*- coding: utf-8 -*-
"""动效守卫（第三百六十三/三百六十四轮）

验法照 docs/MOTION-2026-12-08.md §六：**逐帧采样 / 像素测**，不看单张截图。
  ① 流式「底部渐亮」：气泡底部那截的字**真的更暗**（截图量亮度，不是看 class 在不在）
  ② 收尾后不残留 `.is-streaming`
  ③ 图标行首次出现才有 `is-enter`，重画历史不重播
  ④ 图标错开落位（三个不同的 animation-delay）
  ⑤ 时长确实慢下来了（≥340ms），别被改回 220ms
"""
import json, os, io
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8791/mobile.html"
CHROME = r"C:\Users\cynyf\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe"
STATE = {"ok": True, "generatedAt": 1, "worlds": [{"name": "第一世界", "entries": [], "maps": []}]}
LONG = ("第一世界的民用历是 370 日，四旬月；第二世界没有闰年，一年 360 日。"
        "两边换算不能拿固定步长累加，得走 toEpoch / fromEpoch。") * 5
HERE = os.path.dirname(os.path.abspath(__file__))
out = {"ok": True, "steps": []}


def step(name, data, expect):
    ok = bool(expect(data))
    out["steps"].append({"step": name, "data": data, "pass": ok})
    if not ok:
        out["ok"] = False


def row_profile(img, box):
    """气泡里逐行的「文字亮度」（p99），返回 (第几行, 亮度) 列表（只留真有字的行）"""
    x0, y0, x1, y1 = box
    arr = np.asarray(img.crop((x0, y0, x1, y1)).convert("L"))
    prof = []
    for i, row in enumerate(arr):
        v = int(np.percentile(row, 99))
        if v >= 60:              # 有字（底色大约 25~30）
            prof.append((i, v))
    return prof


def first_last(prof):
    """第一行字 vs 最后一行字：遮罩生效的话最后那行明显更暗"""
    if len(prof) < 3:
        return 0, 0, None
    first, last = prof[0][1], prof[-1][1]
    return first, last, round(last / first, 3) if first else None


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

        page.evaluate("""() => { const i = document.getElementById('say');
          i.value = '说说两个世界的历法差别';
          i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('send').click(); }""")
        page.wait_for_selector(".msg.is-streaming", timeout=15000)
        page.wait_for_timeout(900)      # 让字长到够几行

        # ① 像素：底部那一截比顶部暗（⚠️ 截图是物理像素，要乘 devicePixelRatio）
        box = page.evaluate("""() => { const r = document.querySelector('.msg.is-streaming').getBoundingClientRect();
          const d = window.devicePixelRatio || 1;
          return [Math.round(r.x * d), Math.round(r.y * d),
                  Math.round((r.x + r.width) * d), Math.round((r.y + r.height) * d)]; }""")
        shot = Image.open(io.BytesIO(page.screenshot()))
        prof = row_profile(shot, box)
        first, last, ratio = first_last(prof)
        step("① 流式底部真的更暗（渐变遮罩生效）",
             {"rows": len(prof), "firstRow": first, "lastRow": last, "ratio": ratio,
              "tail": [v for _, v in prof[-6:]],
              "streaming": page.evaluate("() => document.querySelectorAll('.msg.is-streaming').length")},
             lambda d: d["streaming"] == 1 and d["ratio"] is not None and d["ratio"] <= 0.6)

        page.wait_for_function("() => window.__lkMs.tree().path.length === 2", timeout=30000)
        page.wait_for_timeout(600)
        step("② 收尾后不残留 .is-streaming",
             {"streaming": page.evaluate("() => document.querySelectorAll('.msg.is-streaming').length")},
             lambda d: d["streaming"] == 0)

        # ④ 图标错开落位 + ⑤ 时长慢下来了（抓"刚出现"那一瞬的 computed 值）
        page.evaluate("""() => { const i = document.getElementById('say');
          i.value = '那第三世界呢'; i.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('send').click(); }""")
        page.wait_for_function(
            "() => document.querySelectorAll('#msgs .mfoot.is-enter').length > 0", timeout=30000)
        anim = page.evaluate("""() => {
          const f = [...document.querySelectorAll('#msgs .mfoot.is-enter')].pop();
          const btns = [...f.querySelectorAll('.mtool')];
          const cs = getComputedStyle(f);
          return { footDur: cs.animationDuration, footName: cs.animationName,
                   delays: btns.map((x) => getComputedStyle(x).animationDelay),
                   dur: btns.length ? getComputedStyle(btns[0]).animationDuration : null };
        }""")
        step("④ 图标错开落位（三个不同 delay）",
             anim, lambda d: len(set(d["delays"])) >= 2 and d["delays"][0] == "0s")
        step("⑤ 时长慢下来了（≥340ms）",
             anim, lambda d: d["footDur"] == "0.36s" and d["dur"] == "0.38s")

        page.wait_for_function("() => window.__lkMs.tree().path.length === 4", timeout=30000)
        page.wait_for_timeout(700)
        step("③ 老的图标行不重播（只有新两条带 is-enter）",
             {"enter": page.evaluate("() => document.querySelectorAll('#msgs .mfoot.is-enter').length"),
              "feet": page.evaluate("() => document.querySelectorAll('#msgs .mfoot').length")},
             lambda d: d["enter"] == 2 and d["feet"] == 4)

        # ⑤b 切分支淡入的时长
        swap = page.evaluate("""() => { window.__lkMs.paint(true);
          const el = document.getElementById('msgs'); el.classList.add('is-swap');
          const d = getComputedStyle(el).animationDuration;
          el.classList.remove('is-swap'); return d; }""")
        step("⑤b 切分支淡入 340ms", {"swap": swap}, lambda d: d["swap"] == "0.34s")

        # ⑥ 拖到列表边缘回弹（第三百七十五轮）：到顶继续往下拖 ⇒ 容器被拉开；中间拖不动
        page.evaluate("""() => { window.__lkMs.clear();
          for (let i = 0; i < 8; i++) { window.__lkMs.push('user', '问题' + i); window.__lkMs.push('assistant', '回答' + i); }
          window.__lkMs.paint(); document.getElementById('chat')?.classList.add('is-on'); }""")
        page.wait_for_timeout(400)
        bounce = page.evaluate("""() => {
          const box = document.getElementById('msgs');
          const mk = (type, y) => { const t = new Touch({ identifier: 1, target: box, clientX: 100, clientY: y });
            return new TouchEvent(type, { bubbles: true, cancelable: true,
              touches: type === 'touchend' ? [] : [t], changedTouches: [t] }); };
          box.scrollTop = 0;
          box.dispatchEvent(mk('touchstart', 300));
          box.dispatchEvent(mk('touchmove', 400));
          const top = box.style.transform;
          box.dispatchEvent(mk('touchend', 400));
          const back = box.style.transition;
          box.scrollTop = Math.floor(box.scrollHeight / 2);
          box.style.transform = '';
          box.dispatchEvent(mk('touchstart', 300));
          box.dispatchEvent(mk('touchmove', 400));
          const mid = box.style.transform;
          box.dispatchEvent(mk('touchend', 400));
          box.scrollTop = 0; box.style.transform = '';
          return { top, back, mid };
        }""")
        step("⑥ 到边缘再拖有回弹（中间不弹）", bounce,
             lambda d: d["top"].startswith("translateY(2") and "340ms" in d["back"] and d["mid"] == "")

        out["errors"] = errs
        b.close()


if __name__ == "__main__":
    from _serve import ensure_server, stop_server
    _srv = ensure_server()
    try:
        main()
    finally:
        stop_server(_srv)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    import sys
    sys.exit(0 if out["ok"] else 1)
