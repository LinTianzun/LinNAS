#!/usr/bin/env python3
"""从 docs/brand/logo-source.jpg 生成双端图标资源。

产出:
  server/assets/linnas.ico                     托盘图标(多尺寸,覆盖旧蓝点图标)
  server/ui/dist/favicon.ico                   浏览器 favicon(16/32/48)
  android .../mipmap-{mdpi..xxxhdpi}/ic_launcher.png    API 24/25 旧式图标(圆角烘焙)
  android .../mipmap-xxxhdpi/ic_launcher_fg.png         API 26+ 自适应图标前景(432px 全出血)
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs" / "brand" / "logo-source.jpg"

# 托盘/资源管理器用:覆盖到 256,Windows 会按 DPI 选
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
FAVICON_SIZES = [16, 32, 48]
# 旧式启动图标密度表 (dp -> px, mdpi=1x)
LEGACY_DPI = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
# 自适应图标画布 108dp,xxxhdpi=4x -> 432px
ADAPTIVE_FG = 432


def rounded(im: Image.Image, radius_ratio: float = 0.18) -> Image.Image:
    """烘焙圆角(旧式图标在不遮罩的启动器上也不露直角)。"""
    im = im.convert("RGBA")
    r = int(im.width * radius_ratio)
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1],
                                           radius=r, fill=255)
    im.putalpha(mask)
    return im


def main() -> None:
    base = Image.open(SRC)
    if base.size != (1536, 1536):
        base = base.resize((1536, 1536), Image.LANCZOS)
    base = base.convert("RGB")
    print(f"source: {SRC.name} {base.size}")

    # 1) 托盘 .ico(托盘按原始正方形缩放,不做圆角——小尺寸圆角会糊)
    tray_dir = ROOT / "server" / "assets"
    tray_dir.mkdir(parents=True, exist_ok=True)
    tray_ico = tray_dir / "linnas.ico"
    base.save(tray_ico, format="ICO", sizes=[(s, s) for s in ICO_SIZES])
    print(f"tray   : {tray_ico.relative_to(ROOT)} {tray_ico.stat().st_size}B "
          f"sizes={ICO_SIZES}")

    # 2) favicon.ico(同源即可,favicon 不烘焙圆角——16px 下圆角等于糊边)
    fav_dir = ROOT / "server" / "ui" / "dist"
    fav_ico = fav_dir / "favicon.ico"
    base.save(fav_ico, format="ICO", sizes=[(s, s) for s in FAVICON_SIZES])
    print(f"favicon: {fav_ico.relative_to(ROOT)} {fav_ico.stat().st_size}B "
          f"sizes={FAVICON_SIZES}")

    # 3) 旧式启动图标(API 24/25,圆角烘焙)
    res = ROOT / "android" / "app" / "src" / "main" / "res"
    for dpi, px in LEGACY_DPI.items():
        out = res / f"mipmap-{dpi}" / "ic_launcher.png"
        out.parent.mkdir(parents=True, exist_ok=True)
        rounded(base.resize((px, px), Image.LANCZOS)).save(out, format="PNG")
        print(f"legacy : mipmap-{dpi}/ic_launcher.png {px}px")

    # 4) 自适应图标前景(API 26+,全出血交给启动器遮罩裁切)
    fg = res / "mipmap-xxxhdpi" / "ic_launcher_fg.png"
    fg.parent.mkdir(parents=True, exist_ok=True)
    base.resize((ADAPTIVE_FG, ADAPTIVE_FG), Image.LANCZOS).save(fg, format="PNG")
    print(f"adaptive: mipmap-xxxhdpi/ic_launcher_fg.png {ADAPTIVE_FG}px")


if __name__ == "__main__":
    main()
