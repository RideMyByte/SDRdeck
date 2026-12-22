"""Weather charts: a weak chart that begins in the middle is found, noise and a steady tone are not."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent / "plugins/helpers"))
import fax  # noqa: E402

R = fax.RATE


def sound(chart, noise, before=0.0, after=0.0, slant=0.0):
    """Upper sideband sound: white tone, chart (True is black), white tone. Noise is relative to the tone."""
    n = int(len(chart) * R / 2)
    t = np.arange(n) / (R / 2) * (1 - slant) + 0.3
    black = chart[np.minimum(t.astype(int), len(chart) - 1), ((t % 1) * chart.shape[1]).astype(int)]
    f = np.concatenate([np.full(int(before * R), 1.0), np.where(black, -1.0, 1.0), np.full(int(after * R), 1.0)]) * fax.SHIFT + fax.MIDDLE
    x = np.cos(2 * np.pi * np.cumsum(f) / R)
    return (x + noise * np.random.default_rng(2).normal(size=len(x))).astype("f4")


def receive(x):
    out = []
    r = fax.Receiver(lambda grey, slant: out.append((grey, slant)))
    for i in range(0, len(x), 5000):
        r.feed(x[i:i + 5000])
    r.finish()
    return out


def frame(rows):
    c = np.zeros((rows, 1810), bool)
    c[:, 200:208] = c[:, 900:908] = c[:, 1600:1608] = True
    c[::60] = c[1::60] = True
    c[:, :100] = False
    return c


class Fax(unittest.TestCase):
    def test_weak_chart(self):
        [(grey, slant)] = receive(sound(frame(420), 1.6, 60, 130, 40e-6))
        assert 400 <= len(grey) <= 720
        assert abs(slant - 40e-6) < 12e-6 or abs(slant + 40e-6) < 12e-6
        dark = grey[150:350].mean(0)
        assert dark.min() < dark.mean() - 40, "upright lines stay upright"

    def test_nothing(self):
        assert receive(sound(np.zeros((400, 1810), bool), 1.6)) == []
        assert receive(np.random.default_rng(3).normal(size=R * 150).astype("f4")) == []

    def test_two_charts(self):
        lead = np.ones((60, 1810), bool)
        lead[:, :90] = False
        c = np.concatenate([frame(700), np.zeros((20, 1810), bool), lead, frame(700)])
        assert len(receive(sound(c, 0.5, 20, 120))) == 2


if __name__ == "__main__":
    unittest.main()
