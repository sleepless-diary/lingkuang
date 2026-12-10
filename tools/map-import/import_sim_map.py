# -*- coding: utf-8 -*-
"""把 sim-map.json 接进灵框：在指定世界里**新建**一张地图（不动原有地图和任何条目）。

- 读：tools/map-import/sim-map.json（extract_sim_map.py 的产物）
- 写：%APPDATA%\\lingkuang\\worldbuilding.json（先备份成 .bak-import-<时间>）
- ⚠️ 灵框在跑的时候写这个文件可能被它内存里的状态覆盖 ⇒ **先完全退出灵框，再跑这个脚本**。

用法：
  python import_sim_map.py [世界名] [地图名]
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SIM = os.path.join(HERE, "sim-map.json")
DATA = os.path.join(os.environ["APPDATA"], "lingkuang", "worldbuilding.json")


def main() -> int:
    world_name = sys.argv[1] if len(sys.argv) > 1 else "元设定"
    map_name = sys.argv[2] if len(sys.argv) > 2 else "模拟大陆"

    sim = json.load(open(SIM, encoding="utf-8"))
    raw = open(DATA, encoding="utf-8").read()
    data = json.loads(raw)
    ws = data.setdefault("worldsets", {}).setdefault(world_name, {})
    maps = ws.setdefault("maps", [])

    if any(m.get("name") == map_name for m in maps):
        print(f"「{world_name}」里已经有叫「{map_name}」的地图，没动它。换个名字再跑。")
        return 1

    bak = DATA + ".bak-import-" + time.strftime("%Y%m%d-%H%M%S")
    open(bak, "w", encoding="utf-8").write(raw)
    print("备份:", bak)

    m = {
        "id": "sim" + time.strftime("%y%m%d%H%M%S"),
        "name": map_name,
        "width": sim.get("width", 1600),
        "height": sim.get("height", 800),
        "markers": [],
        "regions": sim.get("regions", []),
        "paths": [],
        "lines": sim.get("lines", []),
    }
    maps.append(m)
    # 顺手让这个世界有地图（有些世界 maps 可能是 undefined）
    ws["maps"] = maps
    with open(DATA, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)

    print(f"已写入 {world_name} / {map_name}："
          f"海岸线 {len(m['lines'])} 条、省界 {len(m['regions'])} 个、画布 {m['width']}×{m['height']}")
    print("重启灵框（完全退出再开）就能在地图栏看到。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
