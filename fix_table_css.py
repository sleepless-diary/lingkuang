import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\mobile.html")
s = p.read_text(encoding="utf-8")
old = """      .msgtable { overflow-x: auto; -webkit-overflow-scrolling: touch; margin: .6em 0; max-width: 100%; }
      .msgtable table { border-collapse: collapse; font-size: 12.5px; min-width: 100%; }
      .msgtable th, .msgtable td {
        border: 1px solid var(--border); padding: 5px 8px; text-align: left;
        vertical-align: top; white-space: nowrap; max-width: 16em; overflow-wrap: anywhere;
      }
      .msgtable th { background: var(--surface-2); font-weight: 600; }"""
new = """      .msgtable { overflow-x: auto; -webkit-overflow-scrolling: touch; margin: .6em 0; max-width: 100%; }
      /* width:max-content + 单元格可换行：格子按内容长宽，撑不下就整表左右滑，
         而不是把字挤出边框（第三百九十六轮：原来 nowrap + max-width 会把文字顶到框外）。 */
      .msgtable table { border-collapse: collapse; font-size: 12.5px; min-width: 100%; width: max-content; }
      .msgtable th, .msgtable td {
        border: 1px solid var(--border); padding: 5px 8px; text-align: left;
        vertical-align: top; white-space: normal; overflow-wrap: anywhere; word-break: break-word;
        max-width: 15em; min-width: 3.5em;
      }
      .msgtable th { background: var(--surface-2); font-weight: 600; }
      .msgtable tr + tr td { border-top-color: var(--border); }"""
assert old in s
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")
print("表格样式改好")
