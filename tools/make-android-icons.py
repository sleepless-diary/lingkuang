# -*- coding: utf-8 -*-
"""用桌面端那套图标生成安卓 mipmap（第八百…不，第三百三十一轮）

源图：build/source-icon.png（1:1 方图，桌面 electron-builder 用的同一张）。
生成：
  mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png        （48/72/96/144/192）
  mipmap-*/ic_launcher_round.png                                  （圆形裁切）
  mipmap-*/ic_launcher_foreground.png                             （自适应前景：留安全边距，108dp 里画 72dp）
  mipmap-anydpi-v26/ic_launcher.xml / _round.xml 保留（走 foreground/background）
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'build', 'source-icon.png')
RES = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')

DENSITY = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
FG = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}

def load_square(path):
    im = Image.open(path).convert('RGBA')
    w, h = im.size
    side = min(w, h)
    return im.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2))

def circle_mask(size):
    m = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(m)
    d.ellipse((0, 0, size - 1, size - 1), fill=255)
    return m

def main():
    if not os.path.exists(SRC):
        raise SystemExit('找不到源图标：' + SRC)
    base = load_square(SRC)
    for dens, px in DENSITY.items():
        out = os.path.join(RES, f'mipmap-{dens}')
        os.makedirs(out, exist_ok=True)
        # 普通方图标
        im = base.resize((px, px), Image.LANCZOS)
        im.save(os.path.join(out, 'ic_launcher.png'))
        # 圆形图标
        rnd = im.copy()
        rnd.putalpha(circle_mask(px))
        rnd.save(os.path.join(out, 'ic_launcher_round.png'))
        # 自适应前景：108dp 画布里，图标占中间 72dp（约 2/3），四周透明
        fpx = FG[dens]
        fg = Image.new('RGBA', (fpx, fpx), (0, 0, 0, 0))
        inner = int(fpx * 0.66)
        art = base.resize((inner, inner), Image.LANCZOS)
        off = (fpx - inner) // 2
        fg.paste(art, (off, off), art)
        fg.save(os.path.join(out, 'ic_launcher_foreground.png'))
        print(f'{dens}: {px}px / fg {fpx}px')

if __name__ == '__main__':
    main()
