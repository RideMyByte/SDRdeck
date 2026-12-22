"""Reading the output of dec406 into events."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "plugins", "helpers"))
import beacon406  # noqa: E402

BLOCK = """Protocol: 3 (Standard Location)
Country: 227 (France)
Hex ID: 1C6603C480FFBFF
Identification: Aircraft Address: 01E240
Position (PDF-1): 43.00000 N, 1.25000 E
Latitude offset: -2 min 20 sec
Longitude offset: +7 min 0 sec
Composite position: 42.96111 N, 1.36667 E""".splitlines()


class Beacon(unittest.TestCase):
    def test_distress(self):
        e = beacon406.event(BLOCK)
        self.assertEqual((e["source"], e["lat"], e["lon"], e["data"]["test"]), ("1C6603C480FFBFF", 42.96111, 1.36667, False))
        self.assertEqual(e["text"], "DISTRESS: 406 MHz Standard Location, France, 1C6603C480FFBFF")

    def test_self_test(self):
        e = beacon406.event(BLOCK[:4] + ["Test Protocol: Active"] + BLOCK[4:])
        self.assertTrue(e["data"]["test"])
        self.assertTrue(e["text"].startswith("Test: "))

    def test_west_and_south_without_position(self):
        e = beacon406.event(BLOCK[:3] + ["Composite position: 12.50000 S, 3.25000 W"])
        self.assertEqual((e["lat"], e["lon"]), (-12.5, -3.25))
        self.assertIsNone(beacon406.event(["Protocol: 3 (Standard Location)"]))
        self.assertIsNone(beacon406.event(BLOCK[:3])["lat"])


if __name__ == "__main__":
    unittest.main()
