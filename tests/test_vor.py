"""A made-up VOR: the direction and the name have to come back."""
import math
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "plugins", "helpers"))
import vor  # noqa: E402

KEYS = {"A": ".-", "B": "-...", "C": "-.-."}


def beacon(radial, seconds, offset=0.0, noise=0.02):
    t = np.arange(int(seconds * vor.RATE)) / vor.RATE
    # The same in all directions: 480 Hz on 9960 Hz. Turning: 30 Hz AM, later by the direction.
    ref = np.sin(2 * np.pi * 9960 * t + 16 * np.sin(2 * np.pi * 30 * t))
    var = np.cos(2 * np.pi * 30 * t - math.radians(radial))
    key = np.zeros(len(t))
    dot, at = 0.12, 1.0
    while at < seconds:
        for c in "ABC":
            for s in KEYS[c]:
                n = dot * (1 if s == "." else 3)
                key[int(at * vor.RATE):int((at + n) * vor.RATE)] = 1
                at += n + dot
            at += 2 * dot
        at += 6
    env = 1 + 0.3 * ref + 0.3 * var + 0.1 * key * np.sin(2 * np.pi * 1020 * t)
    r = np.random.default_rng(3)
    return (0.01 * (env * np.exp(2j * np.pi * offset * t) + noise * (r.normal(size=len(t)) + 1j * r.normal(size=len(t))))).astype("c8")


class Vor(unittest.TestCase):
    def test_direction(self):
        for want, offset in ((0, 0), (90, 300), (213, -500), (359, 100)):
            m = vor.measure(beacon(want, 2, offset))
            self.assertTrue(vor.good(m), m)
            self.assertLess(abs((m[0] - want + 180) % 360 - 180), 0.5, (want, m))

    def test_name(self):
        self.assertEqual(vor.ident(vor.tone(beacon(10, 40)))[0], "ABC")

    def test_no_beacon(self):
        r = np.random.default_rng(1)
        x = (r.normal(size=96000) + 1j * r.normal(size=96000)).astype("c8")
        self.assertFalse(vor.good(vor.measure(x)))
        self.assertFalse(vor.good(vor.measure(np.ones(96000, "c8"))))


if __name__ == "__main__":
    unittest.main()
