#!/usr/bin/env python3
"""Generate the overlay artwork for the Sub Challenge stream (1080x1920).

The animation IS the whole stream - there is no video underneath.
The artwork is a full-screen transparent PNG: a heading at the top
("SUBSCRIBE + COMMENT / to see YOUR name here!") and the big chat
panel below it.

Usage: gen_assets.py <WORKDIR>

Creates in WORKDIR:
  panel_plain.png - heading + chat panel, no keyboard
  panel_kb.png    - same, with the on-screen keyboard visible
  balloon.png     - party balloon sprite
  heart.png       - reaction sprite
  star.png        - reaction sprite
"""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
PANEL = (24, 560, 1056, 1896)
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
GOLD = (255, 197, 66, 255)
WHITE = (255, 255, 255, 255)


def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()


def centered(d, text, y, f, fill):
    tw = d.textlength(text, font=f)
    d.text(((W - tw) / 2, y), text, font=f, fill=fill)


def draw_panel(with_keyboard):
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # ---- heading (the call to action, top of the screen) ----
    centered(d, "SUBSCRIBE + COMMENT", 110, font(FONT_BOLD, 62), GOLD)
    centered(d, "to see YOUR name here!", 200, font(FONT_REG, 42), WHITE)
    centered(d, "v", 285, font(FONT_BOLD, 40), GOLD)
    # ---- chat panel ----
    d.rounded_rectangle(PANEL, radius=36, fill=(10, 12, 17, 230),
                        outline=(255, 255, 255, 55), width=3)
    # header: red live dot + title
    d.ellipse([52, 602, 78, 628], fill=(255, 59, 48, 255))
    d.text((94, 588), "NEW SUBSCRIBERS", font=font(FONT_BOLD, 44), fill=WHITE)
    # divider
    d.line([48, 672, 1032, 672], fill=(255, 255, 255, 40), width=2)
    # chat input box
    d.rounded_rectangle([48, 1470, 1032, 1558], radius=42,
                        fill=(255, 255, 255, 24), outline=(255, 255, 255, 80),
                        width=2)
    if with_keyboard:
        rows = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"]
        y = 1596
        for row in rows:
            n = len(row)
            gap = 8
            kw = (984 - (n - 1) * gap) / n
            for i, ch in enumerate(row):
                kx = 48 + i * (kw + gap)
                d.rounded_rectangle([kx, y, kx + kw, y + 54], radius=10,
                                    fill=(38, 43, 52, 255),
                                    outline=(255, 255, 255, 35), width=1)
                f = font(FONT_REG, 29)
                tw = d.textlength(ch, font=f)
                d.text((kx + (kw - tw) / 2, y + 11), ch, font=f,
                       fill=(210, 218, 228, 255))
            y += 66
        # space bar row
        d.rounded_rectangle([248, y, 832, y + 50], radius=10,
                            fill=(38, 43, 52, 255),
                            outline=(255, 255, 255, 35), width=1)
        f = font(FONT_REG, 24)
        label = "S P A C E"
        tw = d.textlength(label, font=f)
        d.text((540 - tw / 2, y + 12), label, font=f,
               fill=(160, 170, 182, 255))
    return img


def draw_balloon():
    img = Image.new("RGBA", (120, 150), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([30, 6, 90, 76], fill=(255, 90, 120, 255),
              outline=(200, 40, 80, 255), width=3)
    d.ellipse([40, 16, 56, 34], fill=(255, 255, 255, 90))
    d.polygon([(54, 76), (47, 90), (61, 90)], fill=(200, 40, 80, 255))
    d.line([(54, 90), (48, 116), (58, 146)], fill=(255, 255, 255, 170),
           width=3)
    return img


def draw_heart():
    img = Image.new("RGBA", (72, 72), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([6, 8, 38, 40], fill=(255, 45, 85, 255))
    d.ellipse([34, 8, 66, 40], fill=(255, 45, 85, 255))
    d.polygon([(7, 30), (65, 30), (36, 66)], fill=(255, 45, 85, 255))
    return img


def draw_star():
    img = Image.new("RGBA", (72, 72), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx, cy, r_out, r_in = 36, 36, 32, 13
    pts = []
    for i in range(10):
        r = r_out if i % 2 == 0 else r_in
        a = -math.pi / 2 + i * math.pi / 5
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    d.polygon(pts, fill=(255, 197, 66, 255))
    return img


def main():
    workdir = sys.argv[1] if len(sys.argv) > 1 else "work"
    os.makedirs(workdir, exist_ok=True)
    draw_panel(False).save(os.path.join(workdir, "panel_plain.png"))
    draw_panel(True).save(os.path.join(workdir, "panel_kb.png"))
    draw_balloon().save(os.path.join(workdir, "balloon.png"))
    draw_heart().save(os.path.join(workdir, "heart.png"))
    draw_star().save(os.path.join(workdir, "star.png"))
    print("assets written to", workdir)


if __name__ == "__main__":
    main()
