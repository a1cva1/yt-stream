#!/usr/bin/env python3
"""Draw the AI avatar for the Avatar Live Stream (1080x1920, transparent).

A young man wearing a black face mask with a gold sound-wave design,
black hoodie with gold accents. Two variants are produced:
  avatar_open.png   - eyes open
  avatar_closed.png - eyes closed (used for the blink animation)

Usage: gen_avatar.py <WORKDIR>
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

SKIN = (198, 145, 108, 255)
SKIN_DARK = (172, 118, 82, 255)
HAIR = (24, 22, 28, 255)
MASK = (18, 20, 26, 255)
MASK_SHADE = (34, 38, 48, 255)
HOODIE = (26, 29, 38, 255)
HOODIE_SHADE = (16, 18, 24, 255)
GOLD = (255, 197, 66, 255)
EYE_WHITE = (245, 245, 245, 255)
IRIS = (74, 46, 28, 255)


def draw_avatar(eyes_open):
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = 540

    # ---------- hoodie / torso ----------
    d.polygon([(cx - 470, 1920), (cx - 430, 1330), (cx - 330, 1180),
               (cx + 330, 1180), (cx + 430, 1330), (cx + 470, 1920)],
              fill=HOODIE)
    # ---------- neck (drawn before the hood so the hood overlaps it) ----
    d.rectangle([cx - 72, 980, cx + 72, 1170], fill=SKIN_DARK)
    # hood bulge behind the neck
    d.ellipse([cx - 300, 1020, cx + 300, 1330], fill=HOODIE_SHADE)
    # chest shading
    d.polygon([(cx - 330, 1180), (cx + 330, 1180), (cx + 430, 1330),
               (cx + 470, 1920), (cx - 470, 1920), (cx - 430, 1330)],
              outline=(255, 255, 255, 18))
    # gold emblem on chest
    d.ellipse([cx - 46, 1560, cx + 46, 1652], outline=GOLD, width=7)
    try:
        f = ImageFont.truetype(FONT_BOLD, 52)
    except Exception:
        f = ImageFont.load_default()
    tw = d.textlength("M", font=f)
    d.text((cx - tw / 2, 1578), "M", font=f, fill=GOLD)
    # drawstrings
    d.line([(cx - 70, 1210), (cx - 88, 1420)], fill=GOLD, width=10)
    d.line([(cx + 70, 1210), (cx + 88, 1420)], fill=GOLD, width=10)
    d.ellipse([cx - 100, 1412, cx - 76, 1436], fill=GOLD)
    d.ellipse([cx + 76, 1412, cx + 100, 1436], fill=GOLD)

    # ---------- ears ----------
    d.ellipse([cx - 268, 760, cx - 196, 900], fill=SKIN)
    d.ellipse([cx + 196, 760, cx + 268, 900], fill=SKIN)

    # ---------- head ----------
    d.ellipse([cx - 235, 470, cx + 235, 1100], fill=SKIN)
    # jaw shaping (slightly narrower chin)
    d.polygon([(cx - 235, 800), (cx + 235, 800), (cx + 170, 1085),
               (cx - 170, 1085)], fill=SKIN)

    # ---------- hair ----------
    d.pieslice([cx - 248, 425, cx + 248, 810], start=180, end=360, fill=HAIR)
    # smooth swept fringe
    d.polygon([(cx - 248, 640), (cx - 190, 560), (cx - 60, 585),
               (cx + 60, 545), (cx + 185, 565), (cx + 248, 630),
               (cx + 248, 690), (cx + 150, 640), (cx + 10, 665),
               (cx - 130, 650), (cx - 248, 700)], fill=HAIR)
    # side fades
    d.rectangle([cx - 248, 660, cx - 208, 800], fill=HAIR)
    d.rectangle([cx + 208, 660, cx + 248, 800], fill=HAIR)

    # ---------- eyebrows ----------
    d.rounded_rectangle([cx - 160, 722, cx - 42, 750], radius=14,
                        fill=HAIR)
    d.rounded_rectangle([cx + 42, 722, cx + 160, 750], radius=14,
                        fill=HAIR)

    # ---------- eyes ----------
    if eyes_open:
        for ex in (cx - 100, cx + 100):
            d.ellipse([ex - 44, 766, ex + 44, 818], fill=EYE_WHITE)
            d.ellipse([ex - 21, 768, ex + 21, 816], fill=IRIS)
            d.ellipse([ex - 10, 780, ex + 10, 802], fill=(15, 10, 8, 255))
            d.ellipse([ex - 5, 774, ex + 6, 788], fill=(255, 255, 255, 220))
            d.arc([ex - 46, 761, ex + 46, 821], start=180, end=360,
                  fill=(30, 24, 20, 255), width=5)
    else:
        for ex in (cx - 100, cx + 100):
            d.arc([ex - 44, 766, ex + 44, 816], start=15, end=165,
                  fill=(30, 24, 20, 255), width=7)

    # ---------- nose hint (above the mask) ----------
    d.line([(cx, 800), (cx - 8, 856)], fill=SKIN_DARK, width=6)
    d.line([(cx - 8, 856), (cx + 10, 858)], fill=SKIN_DARK, width=6)

    # ---------- the mask (nose -> chin) ----------
    d.polygon([(cx - 218, 852), (cx + 218, 852), (cx + 178, 1052),
               (cx + 90, 1128), (cx - 90, 1128), (cx - 178, 1052)],
              fill=MASK)
    d.pieslice([cx - 218, 800, cx + 218, 940], start=0, end=180, fill=MASK)
    # mask shading + seams
    d.line([(cx - 218, 880), (cx - 178, 1052)], fill=MASK_SHADE, width=5)
    d.line([(cx + 218, 880), (cx + 178, 1052)], fill=MASK_SHADE, width=5)
    d.line([(cx, 880), (cx, 1120)], fill=MASK_SHADE, width=4)
    # ear straps
    d.line([(cx - 214, 872), (cx - 252, 830)], fill=MASK, width=12)
    d.line([(cx + 214, 872), (cx + 252, 830)], fill=MASK, width=12)
    # gold sound-wave across the mask
    bars = [(-120, 26), (-88, 48), (-56, 74), (-24, 44), (8, 88),
            (40, 52), (72, 70), (104, 34), (132, 22)]
    for dx, bh in bars:
        d.rounded_rectangle([cx + dx - 9, 985 - bh // 2, cx + dx + 9,
                             985 + bh // 2], radius=9, fill=GOLD)

    return img


def main():
    workdir = sys.argv[1] if len(sys.argv) > 1 else "work"
    os.makedirs(workdir, exist_ok=True)
    draw_avatar(True).save(os.path.join(workdir, "avatar_open.png"))
    draw_avatar(False).save(os.path.join(workdir, "avatar_closed.png"))
    print("avatar written to", workdir)


if __name__ == "__main__":
    main()
