import json, os, time
DATA = os.path.join(os.environ["APPDATA"], "lingkuang", "worldbuilding.json")
sim = json.load(open(r"F:\Projects\lingkuang-v3\tools\map-import\sim-map.json", encoding="utf-8"))
raw = open(DATA, encoding="utf-8").read()
d = json.loads(raw)
ws = d["worldsets"]["元设定"]
maps = ws.get("maps") or []
if not maps:
    raise SystemExit("元设定里没有地图")
base = maps[0]
bak = DATA + ".bak-merge-" + time.strftime("%Y%m%d-%H%M%S")
open(bak, "w", encoding="utf-8").write(raw)
print("备份:", bak)
print("合并前 maps:", [(m["name"], len(m.get("markers", [])), len(m.get("lines", []))) for m in maps])
old_markers = base.get("markers", [])
base["width"] = sim["width"]
base["height"] = sim["height"]
base["lines"] = sim["lines"]
base["regions"] = sim["regions"]
base["markers"] = old_markers
base["terrain"] = {"style": "island", "form": "ridge", "seed": 7}
ws["maps"] = [base]
with open(DATA, "w", encoding="utf-8") as f:
    json.dump(d, f, ensure_ascii=False)
print("合并后 maps:", [(m["name"], m["width"], m["height"], len(m["markers"]), len(m["lines"]), len(m["regions"])) for m in ws["maps"]])
