import importlib.util, unittest
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location("drm", Path(__file__).parent.parent / "plugins/helpers/drm.py")
drm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drm)


class Loudness(unittest.TestCase):
    def run_level(self, amplitude, seconds=20):
        x = (np.sin(np.arange(48000 * seconds) * 0.05) * amplitude * 32767).astype("<i2").repeat(2).tobytes()
        f = drm.Loudness()
        y = np.frombuffer(b"".join(f(x[i:i + 7680]) for i in range(0, len(x), 7680)), "<i2") / 32768
        return y[-96000:]

    def test_quiet_is_raised_loud_is_kept(self):
        self.assertAlmostEqual(float(np.sqrt(np.mean(self.run_level(0.014) ** 2))), 0.099, delta=0.01)
        self.assertAlmostEqual(float(np.max(self.run_level(0.8))), 0.8, delta=0.01)

    def test_sudden_loudness_does_not_clip_and_silence_stays_silent(self):
        f = drm.Loudness()
        quiet, loud = (np.full(3840, 300, "<i2").tobytes(), np.full(3840, 30000, "<i2").tobytes())
        for _ in range(200):
            f(quiet)
        self.assertLessEqual(int(np.max(np.frombuffer(f(loud), "<i2"))), 31200)
        self.assertEqual(f(bytes(7680)), bytes(7680))


if __name__ == "__main__":
    unittest.main()
