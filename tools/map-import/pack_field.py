# -*- coding: utf-8 -*-
"""把行星模拟的**原始场**打成一个给手机用的小包（不是矢量，是真数值）。

- 输入：F:\\archive\\dsh-wechat-planet-2026-11-27\\_planet_v7\\{h0.npy, prov.npy}
- 输出：%APPDATA%\\lingkuang\\sim-field.bin
  格式（小端）：magic 8B "LKFIELD1" | u32 w | u32 h | f32 scale | i16 * w*h（海拔，米）| u8 * w*h（省 id，255=海）
  512×1024 时约 1.5 MB —— 手机能整包塞进 IndexedDB，AI 用 js 在本地算。

用法：
  F:\\Projects\\world-map\\venv\\Scripts\\python.exe pack_field.py [宽 512]
"""
import os
import struct
import sys

import numpy as np

SRC = r"F:\archive\dsh-wechat-planet-2026-11-27\_planet_v7"
OUT = os.path.join(os.environ["APPDATA"], "lingkuang", "sim-field.bin")
DEFAULT_W = 512


def main() -> int:
    want_w = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_W
    h_full = np.load(os.path.join(SRC, "h0.npy"), mmap_mode="r")
    p_full = np.load(os.path.join(SRC, "prov.npy"), mmap_mode="r")
    H, W = h_full.shape
    w = want_w
    h = int(round(w * H / W))
    step_y, step_x = H // h, W // w
    heights = np.asarray(h_full[::step_y, ::step_x][:h, :w], dtype=np.float32)
    prov = np.asarray(p_full[::step_y, ::step_x][:h, :w])

    # h0 单位是 km（KB 记载 h0.npy 为 km）⇒ 换成米；海面以下存负值
    scale = 1000.0
    meters = np.clip(heights * scale, -11000, 9000).astype(np.int16)
    land = (heights > 0)
    prov_u8 = np.where(land, np.clip(prov, 0, 254), 255).astype(np.uint8)
    print(f"降采样到 {w}×{h}，陆地 {round(float(land.mean()) * 100, 1)}%，海拔范围 "
          f"{int(meters.min())}~{int(meters.max())} m，省 id {sorted(set(prov_u8[land].ravel().tolist()))[:12]}")

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "wb") as f:
        f.write(b"LKFIELD1")
        f.write(struct.pack("<II", w, h))
        f.write(struct.pack("<f", scale))
        f.write(meters.tobytes())
        f.write(prov_u8.tobytes())
    print("写出", OUT, round(os.path.getsize(OUT) / 1024 / 1024, 2), "MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
