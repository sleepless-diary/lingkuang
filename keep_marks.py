import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\src\mobile.ts")
s = p.read_text(encoding="utf-8")

# 拉整份时保住"手机独有的标记/区域"（第三百九十五轮）
old = """        if (!d || !d.ok) { if (say) say.textContent = '连不上电脑'; reset(); return; }
        state = d;"""
new = """        if (!d || !d.ok) { if (say) say.textContent = '连不上电脑'; reset(); return; }
        /* ⚠️ 整份替换会把"手机上才有的地图标记/区域"冲掉 —— AI 刚标的点、刚画的区全没了。
           （用户 2026-12-10 报「AI 画的点手机上看不到」，其实是又被拉了一次。）
           ⇒ 拉之前先把手机这边的标记/区域按「世界+地图名」并进电脑那份，同名的不重复。 */
        const kept = mergePhoneMapEdits(d, state);
        state = d;"""
assert old in s
s = s.replace(old, new, 1)

# 提示：告诉用户保住了多少
old2 = """        graphCache = null;
        applyTheme(state.theme);
        renderView();
        const pk = document.getElementById('cfg');"""
new2 = """        graphCache = null;
        applyTheme(state.theme);
        renderView();
        if (say && kept) say.textContent = kept;
        const pk = document.getElementById('cfg');"""
assert old2 in s
s = s.replace(old2, new2, 1)

# 辅助函数：放在 reconDown 之前
anchor = "  const down = document.getElementById('reconDown') as HTMLButtonElement | null;"
helper = """  /** 把手机那份里「电脑没有」的标记/区域并进电脑那份（按 世界+地图名+label/名字 去重）。
   *  返回一句人话（没保住东西就返回空串）。 */
  const mergePhoneMapEdits = (target: State, mine: State | null): string => {
    if (!mine || !mine.worlds) return '';
    let mk = 0;
    let rg = 0;
    for (const mw of mine.worlds) {
      const tw = (target.worlds || []).find((x) => x.name === mw.name);
      if (!tw) continue;
      const tm = (tw.maps || [])[0];
      if (!tm) continue;
      for (const mm of mw.maps || []) {
        if (mm.name !== tm.name) continue;
        const haveM = new Set((tm.markers || []).map((k) => `${k.label}@${Math.round(k.x)},${Math.round(k.y)}`));
        for (const k of mm.markers || []) {
          const key = `${k.label}@${Math.round(k.x)},${Math.round(k.y)}`;
          if (haveM.has(key)) continue;
          tm.markers.push(k);
          haveM.add(key);
          mk += 1;
        }
        const haveR = new Set((tm.regions || []).map((r) => r.name));
        for (const r of mm.regions || []) {
          if (haveR.has(r.name)) continue;
          tm.regions.push(r);
          haveR.add(r.name);
          rg += 1;
        }
      }
    }
    if (!mk && !rg) return '';
    return `拉好了；手机上加的 ${mk} 个标记、${rg} 个区域也留着了`;
  };

"""
assert anchor in s
s = s.replace(anchor, helper + anchor, 1)
p.write_text(s, encoding="utf-8")
print("pull 时保住手机的地图改动")
