import pathlib
p = pathlib.Path(r"F:\Projects\lingkuang-v3\.review\probe-pull-marker.py")
s = p.read_text(encoding="utf-8")
s = s.replace('''out["after_add"]=page.evaluate("() => window.__lkRunTool('read_map',{}).split('\\\\n')[3]")''',
              '''out["after_add"]=page.evaluate("() => window.__lkRunTool('read_map',{})")
        out["marks_then"]=page.evaluate("() => [...document.querySelectorAll('#mapmarks .mapmark')].map(e=>e.dataset.label)")''')
s = s.replace('''out["after_pull"]=page.evaluate("() => window.__lkRunTool('read_map',{}).split('\\\\n')[3]")''',
              '''out["after_pull"]=page.evaluate("() => window.__lkRunTool('read_map',{})")
        out["marks_after"]=page.evaluate("() => [...document.querySelectorAll('#mapmarks .mapmark')].map(e=>e.dataset.label)")''')
p.write_text(s, encoding="utf-8")
print("probe 改好")
