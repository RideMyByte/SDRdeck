"""A picture in Martin 1 comes back, also with noise; a start signal followed by nothing but noise gives none."""
import importlib.util
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np

HELPER = Path(__file__).parent.parent / "plugins/helpers/textmodes.py"
R = 24000
SPEED = 6


def sound(rgb, noise, after=None):
    """`after` seconds behind the start signal only noise is left."""
    tones = [(1900, .3), (1200, .01), (1900, .3), (1200, .03)]
    bits = [44 >> i & 1 for i in range(7)]
    tones += [(1100 if b else 1300, .03) for b in bits + [sum(bits) & 1]] + [(1200, .03)]
    f, length = [np.full(1, t[0], float) for t in tones], [t[1] for t in tones]
    head = sum(length)
    for line in rgb:
        f.append(np.array([1200.0, 1500.0]))
        length += [.004862, .000572]
        for c in (1, 2, 0):
            f.append(np.append(1500 + 800 * line[:, c] / 255, 1500.0))
            length += [.1464 / 320] * 320 + [.000572]
    f = np.concatenate(f)
    edge = np.cumsum(length)
    t = np.arange(int(edge[-1] * R)) / R
    x = np.cos(2 * np.pi * np.cumsum(f[np.minimum(np.searchsorted(edge, t, "right"), len(f) - 1)]) / R)
    if after is not None:
        x[t > head + after] = 0
    return (0.3 * (x + noise * np.random.default_rng(3).normal(size=len(x)))).astype("f4")


def pictures(x):
    with tempfile.TemporaryDirectory() as d:
        p = subprocess.Popen([sys.executable, HELPER, "sstv", "--pictures", d], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        x = np.append(x, np.zeros(R, "f4"))
        # Faster than on air, but not so fast that the decoder loses samples.
        for i in range(0, len(x), R // 4):
            p.stdin.write(x[i:i + R // 4].tobytes())
            p.stdin.flush()
            time.sleep(0.25 / SPEED)
        out = p.communicate(timeout=60)[0]
        return [json.loads(l) for l in out.splitlines()], len(list(Path(d).glob("sstv-*.jpg")))


def drawing():
    y, x = np.mgrid[:256, :320]
    c = np.stack([x * 0.8, y * 1.0, 255 - x * 0.8], 2)
    c[60:120, 40:140] = (250, 250, 40)
    c[(x - 220) ** 2 + (y - 150) ** 2 < 2500] = (20, 20, 160)
    return c


@unittest.skipUnless(importlib.util.find_spec("pycsdr"), "python3-csdr is not here")
class Sstv(unittest.TestCase):
    def test_clear_picture(self):
        self.assertEqual(pictures(sound(drawing(), 0.05))[1], 1)

    def test_weak_picture(self):
        self.assertEqual(pictures(sound(drawing(), 0.7))[1], 1)

    def test_noise_gives_no_picture(self):
        self.assertEqual(pictures(sound(drawing(), 0.5, after=0.0)), ([], 0))


if __name__ == "__main__":
    unittest.main()
