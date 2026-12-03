#!/usr/bin/env python3
"""Encode editor captures as guide videos or single-play animations."""

import argparse
import json
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile

from PIL import Image


def encode_video(frames_dir, frames, destination):
    # Quantize cumulative time to 25 fps so individual rounding never slows the clip.
    lines = ['ffconcat version 1.0']
    elapsed = previous_tick = 0
    for frame in frames:
        elapsed += frame['duration']
        tick = round(elapsed / 40)
        if tick > previous_tick:
            lines += [f"file {frame['name']}", f'duration {(tick - previous_tick) / 25:.2f}']
            previous_tick = tick
    # Repeat the last file so the concat demuxer keeps its full hold time.
    lines += [f"file {frames[-1]['name']}", 'duration 0.04']
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=frames_dir, delete=False) as manifest:
        manifest.write('\n'.join(lines) + '\n')
    try:
        subprocess.run([
            'ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
            '-f', 'concat', '-i', manifest.name, '-an', '-vf', 'fps=25', '-t', f'{previous_tick / 25:.2f}',
            '-c:v', 'libvpx-vp9', '-crf', '28', '-b:v', '0', '-pix_fmt', 'yuv420p',
            '-g', '50', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1',
            str(destination.resolve()),
        ], check=True)
    finally:
        Path(manifest.name).unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frames", type=Path)
    parser.add_argument("--gif-dir", type=Path)
    parser.add_argument("--video-dir", type=Path)
    args = parser.parse_args()
    assets = Path(__file__).resolve().parent / "web/assets/model3d/guide-demo"
    index = json.loads((args.frames / "index.json").read_text(encoding="utf-8"))
    for key, frames in index.items():
        guide, _, step = key.rpartition("-")
        if args.video_dir:
            folder = args.video_dir / guide
            folder.mkdir(parents=True, exist_ok=True)
            encode_video(args.frames, frames, folder / f"{step}.webm")
            poster = folder / f"{step}-still.png"
            if not poster.exists():
                with Image.open(args.frames / frames[0]["name"]) as first:
                    first.convert("RGB").save(poster, optimize=True)
            continue
        folder = assets / guide
        folder.mkdir(parents=True, exist_ok=True)
        images = []
        for frame in frames:
            with Image.open(args.frames / frame["name"]) as source:
                images.append(source.convert("RGB"))
        sampler = Image.new("RGB", (images[0].width, images[0].height * len(images)))
        for offset, frame in enumerate(images):
            sampler.paste(frame, (0, frame.height * offset))
        palette = sampler.quantize(colors=128)
        images = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in images]
        durations = [frame["duration"] for frame in frames]
        if sum(durations) > 4800:
            durations = [max(80, 4800 * duration // sum(durations)) for duration in durations]
        images[0].save(folder / f"{step}.png", save_all=True, append_images=images[1:],
                       duration=durations, loop=1, optimize=True)
        images[0].save(folder / f"{step}-still.png", optimize=True)
        if args.gif_dir:
            gifs = args.gif_dir / guide
            gifs.mkdir(parents=True, exist_ok=True)
            images[0].save(gifs / f"{step}.gif", save_all=True, append_images=images[1:],
                           duration=durations, optimize=True)
    print(f"Encoded {len(index)} guide clips.")


if __name__ == "__main__":
    main()
