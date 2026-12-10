# -*- coding: utf-8 -*-
"""把行星模拟（h0.npy）提取成灵框地图能吃的矢量数据：海岸线 + 省界多边形。

- 输入：F:\\archive\\dsh-wechat-planet-2026-11-27\\_planet_v7\\{h0.npy, prov.npy}
- 输出：tools/map-import/sim-map.json（lines + regions，坐标归一化 0~1）
        tools/map-import/sim-preview.png（叠在原图上，肉眼核对用）

用法（用带 numpy/matplotlib 的 python）：
  F:\\Projects\\world-map\\venv\\Scripts\\python.exe extract_sim_map.py
"""
import json
import os

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.path import Path  # noqa: E402
from PIL import Image  # noqa: E402

SRC = r"F:\archive\dsh-wechat-planet-2026-11-27\_planet_v7"
OUT = os.path.dirname(os.path.abspath(__file__))
DS = 4                    # 降采样倍数（4096×8192 → 1024×2048）
MAX_POINTS = 400          # 每条轮廓最多保留多少点（120 太糙，放港口不够用）
MAX_COAST = 14            # 最多保留几条海岸线
MAX_PROV = 12             # 最多保留几个省


def simplify(pts, maxn=MAX_POINTS):
    pts = np.asarray(pts, dtype=float)
    if len(pts) <= maxn:
        return pts
    idx = np.linspace(0, len(pts) - 1, maxn).astype(int)
    return pts[idx]


def rings_at(levels, field):
    """返回 [(面积, 归一化点集)]：matplotlib 的 contour 拿闭合环。"""
    H, W = field.shape
    fig, ax = plt.subplots()
    cs = ax.contour(field, levels=levels)
    out = []
    for level, segs in zip(cs.levels, cs.allsegs):
        for seg in segs:
            if len(seg) < 12:
                continue
            p = simplify(seg)
            # contour 的坐标是 (x=列, y=行) ⇒ 归一化到 0~1（y 从上往下，和图片一致）
            norm = np.column_stack([p[:, 0] / (W - 1), p[:, 1] / (H - 1)])
            area = abs(float(np.dot(norm[:, 0], np.roll(norm[:, 1], 1)) -
                              np.dot(norm[:, 1], np.roll(norm[:, 0], 1))) / 2)
            out.append({"level": float(level), "area": area,
                        "points": [[round(float(a), 4), round(float(b), 4)] for a, b in norm]})
    plt.close(fig)
    return out


def main():
    h = np.load(os.path.join(SRC, "h0.npy"), mmap_mode="r")[::DS, ::DS].astype(np.float32)
    prov = np.load(os.path.join(SRC, "prov.npy"), mmap_mode="r")[::DS, ::DS]
    print("h0 降采样后", h.shape, "陆地占比", round(float((h > 0).mean()) * 100, 1), "%")

    coast = sorted(rings_at([0.0], h), key=lambda r: -r["area"])[:MAX_COAST]
    lines = [{"kind": "coast", "points": r["points"]} for r in coast if r["area"] > 1e-5]
    print("海岸线", len(lines), "条，最大面积", round(coast[0]["area"], 4) if coast else 0)

    # 省界：每个 id 在 id+0.5 提等值线（整数场 ⇒ 半格就是边界）
    ids = [int(v) for v in np.unique(prov) if int(v) >= 0]
    regions = []
    for pid in ids[:MAX_PROV]:
        rs = rings_at([pid + 0.5], prov)
        rs = [r for r in rs if r["area"] > 2e-4]
        if not rs:
            continue
        rs.sort(key=lambda r: -r["area"])
        regions.append({"name": f"省 {pid}", "cx": None, "cy": None,
                        "points": rs[0]["points"]})
    print("省界", len(regions), "个")

    data = {"width": 1600, "height": 800,
            "lines": lines, "regions": regions,
            "source": "planet_v7 h0.npy / prov.npy, DS=4"}
    with open(os.path.join(OUT, "sim-map.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    print("写出 sim-map.json", round(os.path.getsize(os.path.join(OUT, "sim-map.json")) / 1024, 1), "KB")

    # 预览：陆地填色 + 提取出的轮廓画上去
    fig, ax = plt.subplots(figsize=(12, 6), dpi=110)
    ax.imshow(h, cmap="terrain", vmin=-3, vmax=3, origin="upper")
    for r in coast[:MAX_COAST]:
        p = np.asarray(r["points"])
        ax.plot(p[:, 0] * (h.shape[1] - 1), p[:, 1] * (h.shape[0] - 1), lw=0.8, color="#102030")
    for rg in regions:
        p = np.asarray(rg["points"])
        ax.plot(p[:, 0] * (h.shape[1] - 1), p[:, 1] * (h.shape[0] - 1), lw=0.5, color="#c25a3a", alpha=.7)
    ax.set_axis_off()
    fig.tight_layout(pad=0)
    prev = os.path.join(OUT, "sim-preview.png")
    fig.savefig(prev)
    plt.close(fig)
    print("预览", prev, Image.open(prev).size)


if __name__ == "__main__":
    main()
