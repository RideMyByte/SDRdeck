import importlib.util, tempfile, unittest
from pathlib import Path

import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location("pictures", Path(__file__).parent.parent / "plugins/helpers/pictures.py")
pictures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pictures)


class Noise(unittest.TestCase):
    def test_noise_and_clouds(self):
        r = np.random.default_rng(1)
        small = r.normal(0, 1, (30, 50))
        clouds = np.asarray(Image.fromarray(small.astype("f4")).resize((1500, 900), Image.BICUBIC)) * 30 + 120 + r.normal(0, 4, (900, 1500))
        plain = 5 + r.normal(0, 2, (900, 1500))
        # Blocks of 112 pixels with a level of their own, as a damaged channel looks, and a gap without signal.
        blocks = np.repeat(np.repeat(r.normal(90, 40, (113, 14)), 8, 0), 112, 1)[:900, :1500] + r.normal(0, 2, (900, 1500)[:1] + (min(1500, 14 * 112),))[:, :1500]
        gap = clouds.copy()
        gap[200:700] = 0
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "MSU").mkdir()
            for name, a in {"IR": clouds, "IR_map": plain, "A": plain, "A_corrected": clouds, "B": blocks, "C": gap, "D": np.zeros((900, 1500))}.items():
                Image.fromarray(np.clip(a, 0, 255).astype("u1")).save(Path(d) / "MSU" / f"{name}.png")
            self.assertEqual(pictures.noise(Path(d)), ["MSU/A.png", "MSU/A_corrected.png", "MSU/B.png", "MSU/D.png"])


if __name__ == "__main__":
    unittest.main()
