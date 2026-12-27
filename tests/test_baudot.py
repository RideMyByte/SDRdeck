import sys
import unittest
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent / "plugins" / "helpers"))
from baudot import FIGURES, LETTERS, RATE, Baudot  # noqa: E402

TEXT = "SEEWETTERBERICHT 27.12.2026, 1700 UTC:\nWIND: SUEDWEST 5 BIS 6, SEEGANG 1,5 METER.\n" * 3


def keyed(text, shift, offset=0.0):
    bits, figures = [1] * 100, False
    for c in text:
        if c not in " \n" and (c in LETTERS) == figures:
            figures = not figures
            bits += [0] + [27 >> b & 1 if figures else 1 for b in range(5)] + [1, 1]
        v = (FIGURES if figures else LETTERS).index(c)
        bits += [0] + [v >> b & 1 for b in range(5)] + [1, 1]
    f = np.repeat(np.array(bits + [1] * 100) * 2.0 - 1, RATE // 50) * shift / 2 + offset
    return np.exp(2j * np.pi * np.cumsum(f) / RATE)


def read(x, shift):
    d, out = Baudot(shift), ["", ""]
    for i in range(0, len(x), 1000):
        out = [a + b for a, b in zip(out, d.feed(x[i:i + 1000].astype(np.complex64)))]
    return out


class Teletype(unittest.TestCase):
    def test_both_meanings_of_the_tones(self):
        x = keyed(TEXT, 85)
        self.assertIn(TEXT, read(x, 85)[0])
        self.assertIn(TEXT, read(np.conj(x), 85)[1])

    def test_noise_offset_and_fading(self):
        rng = np.random.default_rng(1)
        for shift, offset in ((85, 0), (85, 12), (450, -18)):
            x = keyed(TEXT, shift, offset)
            x = x * (0.75 + 0.25 * np.sin(np.arange(len(x)) / RATE * 1.3))
            # In the whole 12 kHz the noise is about 8 dB stronger than the signal.
            x = x + 1.4 * (rng.normal(size=len(x)) + 1j * rng.normal(size=len(x)))
            t = read(x, shift)[0]
            wrong = 1 - SequenceMatcher(None, t, TEXT, False).ratio()
            self.assertLess(wrong, 0.05, (shift, offset, t[:200]))


if __name__ == "__main__":
    unittest.main()
