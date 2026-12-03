#!/usr/bin/env python3
"""Rebuild the two print-check examples with Pillow."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ASSETS = Path(__file__).resolve().parent / "web/assets/model3d"
BACKGROUND = "#edf3f5"
FRAME = (340, 144)


def scene(x, width, depth, height):
    image = Image.new("RGB", FRAME, BACKGROUND)
    draw = ImageDraw.Draw(image)

    def point(a, b, z=0):
        return (164 + (a - b) * 2.30, 82 + (a + b) * 0.84 - z * 2)

    corners = [(-30, -30), (30, -30), (30, 30), (-30, 30)]
    plate = [point(a, b) for a, b in corners]
    draw.polygon(plate, fill="#ffffff")
    for pos in range(-24, 30, 6):
        draw.line([point(pos, -30), point(pos, 30)], fill="#c7d7de")
        draw.line([point(-30, pos), point(30, pos)], fill="#c7d7de")
    draw.line(plate + plate[:1], fill="#657f8a", width=2)

    left, right = x - width / 2, x + width / 2
    front, back = -6 - depth / 2, -6 + depth / 2
    footprint = [(left, front), (right, front), (right, back), (left, back)]
    base = [point(a, b) for a, b in footprint]
    top = [point(a, b, height) for a, b in footprint]
    fits = left >= -30 and right <= 30
    faces = ("#4d8c91", "#2d686f", "#20545c") if fits else ("#d57957", "#aa472b", "#873723")
    draw.polygon([top[1], top[2], base[2], base[1]], fill=faces[1])
    draw.polygon([top[2], top[3], base[3], base[2]], fill=faces[2])
    draw.polygon(top, fill=faces[0], outline=faces[2], width=1)
    return image


def render(name, before, after):
    frames = []
    for frame in range(24):
        amount = frame / 23
        eased = amount * amount * (3 - 2 * amount)
        frames.append(scene(*(start + (end - start) * eased for start, end in zip(before, after))))
    durations = [900, *([60] * 22), 1100]
    frames[0].save(ASSETS / f"{name}.png", save_all=True, append_images=frames[1:],
                   duration=durations, loop=1, optimize=True)
    still = Image.new("RGB", (440, 130), BACKGROUND)
    draw = ImageDraw.Draw(still)
    font = ImageFont.truetype(ASSETS / "Metrophobic-Regular.ttf", 20)
    for offset, frame, label in ((0, frames[0], "Før"), (220, frames[-1], "Efter")):
        still.paste(frame.resize((220, 93), Image.Resampling.LANCZOS), (offset, 33))
        draw.text((offset + 110, 17), label, font=font, anchor="mm", fill="#27343c")
    draw.line([(220, 7), (220, 122)], fill="#a5bec7")
    still.save(ASSETS / f"{name}-still.png", optimize=True)


if __name__ == "__main__":
    render("print-move-in", (28, 21, 20, 14), (3, 21, 20, 14))
    render("print-shrink", (0, 68, 23, 18), (0, 43, 14.5, 11.4))
