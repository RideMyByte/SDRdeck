#!/usr/bin/env python3
"""Which pictures of a satellite show something? Writes pictures.json: the files that are only noise.

In a real picture neighbouring lines resemble each other. Noise and the transmission blocks of an empty
channel only do so along the line, so the likeness from line to line decides."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = 200_000_000
LIKE = 0.4


def likeness(a):
    """Correlation of 8 x 8 blocks with the ones below, without what whole lines have in common."""
    h, w = a.shape[0] // 8 * 8, a.shape[1] // 8 * 8
    if h < 16 or w < 16:
        return 0.0
    b = a[:h, :w].reshape(h // 8, 8, w // 8, 8)
    mean, ok = b.mean((1, 3)), b.std((1, 3)) > 0
    n = ok.sum(1, keepdims=True)
    mean = np.where(ok, mean, 0)
    mean = mean - mean.sum(1, keepdims=True) / np.maximum(n, 1)
    both = ok[1:] & ok[:-1]
    if both.sum() < 100:
        return 0.0
    x, y = mean[1:][both], mean[:-1][both]
    return float(np.corrcoef(x, y)[0, 1]) if x.std() > 0 and y.std() > 0 else 0.0


def origin(name):
    """Maps and corrected pictures are made from another one and share its fate: their own shape misleads."""
    stem = name.removesuffix(".png")
    for s in ("_map", "_corrected", "_projected"):
        stem = stem.removesuffix(s)
    return stem.removeprefix("rgb_") if name.endswith("_projected.png") else stem


def noise(folder):
    files = sorted(p for p in Path(folder).rglob("*.png") if p.stat().st_size > 0)
    seen = {}
    for p in files:
        if origin(p.name) == p.stem:
            with Image.open(p) as im:
                seen[p.parent / p.stem] = likeness(np.asarray(im.convert("L"), "f4"))
    # Without its origin nothing is known, so the picture stays visible.
    return [str(p.relative_to(folder)) for p in files if seen.get(p.parent / origin(p.name), 1) < LIKE]


if __name__ == "__main__":
    for d in sys.argv[1:]:
        target = Path(d) / "pictures.json"
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(noise(Path(d))))
        tmp.replace(target)
