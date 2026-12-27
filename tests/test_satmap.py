import importlib.util, unittest
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location("satmap", Path(__file__).parent.parent / "plugins/helpers/satmap.py")
satmap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(satmap)


class Map(unittest.TestCase):
    def test_projection_goes_both_ways(self):
        for lat, lon in ((36.5, -10.0), (51.0, 10.4), (63.5, 30.0)):
            a, b = satmap.geographic(*satmap.mercator(np.array(lat), np.array(lon)))
            self.assertAlmostEqual(float(a), lat)
            self.assertAlmostEqual(float(b), lon)

    def test_only_single_gaps_are_filled(self):
        n = satmap.LINES
        a = np.full((n * 8, 4), 100, "u1")
        a[n * 2:n * 3] = 0
        a[n * 4:n * 6] = 0
        out = satmap.bridge(a)
        self.assertTrue((out[n * 2:n * 3] == 100).all())
        self.assertTrue((out[n * 4:n * 6] == 0).all(), "two blocks are too much to guess")
        self.assertTrue((a[n * 2:n * 3] == 0).all(), "the original stays")

    def test_a_folder_without_a_picture(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            self.assertIn("error", satmap.one(d))
            self.assertTrue((Path(d) / "map.json").is_file(), "so that nobody tries again")


if __name__ == "__main__":
    unittest.main()
