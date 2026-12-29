import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent / "plugins" / "helpers"))
from baudot import FIGURES, LETTERS, RATE  # noqa: E402
from teletype import Teletype, tones  # noqa: E402

TEXT = "RYRYRYRY CQ CQ CQ DE DL1ABC DL1ABC DL1ABC PSE K\nDL1ABC DE G4XYZ G4XYZ UR RST 599 599 IN LONDON NAME IS JOHN\n" * 3


def keyed(text, shift, speed, offset):
    """As amateurs type: a stop bit and a half, letters again after every space."""
    bits, figures = [(1, 8)], False
    for c in text:
        if c not in " \n" and (c in LETTERS) == figures:
            figures = not figures
            v = 27 if figures else 31
            bits += [(0, 1)] + [(v >> b & 1, 1) for b in range(5)] + [(1, 1.5)]
        v = (FIGURES if figures else LETTERS).index(c)
        bits += [(0, 1)] + [(v >> b & 1, 1) for b in range(5)] + [(1, 1.5)]
        figures = figures and c != " "
    ends = np.cumsum([n for _, n in bits]) * RATE / speed
    f = np.array([b for b, _ in bits])[np.searchsorted(ends, np.arange(int(ends[-1])), "right")] * 2.0 - 1
    return np.exp(2j * np.pi * np.cumsum(f * shift / 2 + offset) / RATE)


def read(x):
    got = []
    t = Teletype(lambda *m: got.append(m))
    for i in range(0, len(x), 6000):
        t.feed(x[i:i + 6000].astype(np.complex64))
    t.flush()
    return got


def noise(n, level, seed=1):
    r = np.random.default_rng(seed)
    return level * (r.normal(size=n) + 1j * r.normal(size=n))


class Search(unittest.TestCase):
    def test_speed_shift_and_place_are_found(self):
        for shift, speed, offset, turn in ((170, 45.45, 330, False), (170, 45.45, -610, True), (450, 50, 120, False), (170, 75, 0, False)):
            x = keyed(TEXT, shift, speed, offset)
            x = x + noise(len(x), 0.8)
            got = read(np.conj(x) if turn else x)
            text = " ".join(m[0] for m in got)
            self.assertIn("DE G4XYZ G4XYZ UR RST 599 599 IN LONDON NAME IS JOHN", text, (shift, speed))
            self.assertEqual((got[0][2], got[0][3]), (speed, shift))
            self.assertLess(abs(got[0][4] - (-offset if turn else offset)), 20)
            self.assertTrue({m[1] for m in got} & {"DL1ABC", "G4XYZ"})

    def test_noise_a_carrier_and_other_modes_stay_silent(self):
        n = 60 * RATE
        t = np.arange(n) / RATE
        self.assertEqual(read(noise(n, 1)), [])
        self.assertEqual(read(np.exp(2j * np.pi * 200 * t) + noise(n, 0.5)), [])
        # Two carriers at the right distance.
        self.assertEqual(read(np.exp(2j * np.pi * 85 * t) + np.exp(-2j * np.pi * 85 * t) + noise(n, 0.5)), [])
        # The same two tones, but bits without start and stop.
        for speed in (45.45, 50, 100):
            b = np.random.default_rng(3).integers(0, 2, n) * 2 - 1
            f = b[(t * speed).astype(int)] * 85.0
            self.assertEqual(read(np.exp(2j * np.pi * np.cumsum(f) / RATE) + noise(n, 0.5)), [], speed)

    def test_the_two_tones(self):
        x = keyed(TEXT, 170, 45.45, -300)[:8 * RATE]
        self.assertIsNotNone(tones(x + noise(len(x), 1.0)))
        self.assertIsNone(tones(noise(8 * RATE, 1.0)))


if __name__ == "__main__":
    unittest.main()
