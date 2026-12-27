import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "plugins" / "helpers"))
import js8  # noqa: E402


def piece(text, freq=7079466.0, call=None, first=False, last=False, grid=None, snr=-10.0):
    return {"freq": freq, "snr": snr, "text": text, "call": call, "grid": grid, "first": first, "last": last}


class Js8(unittest.TestCase):
    def test_pieces_become_one_message(self):
        w, d = js8.collect([], [piece("EA1ABC: DL1XYZ ", call="EA1ABC", first=True), piece("OTHER ", freq=7078900.0)], 0)
        self.assertEqual(d, [])
        w, d = js8.collect(w, [piece(" TU 4 ANS", freq=7079468.0, snr=-7.0)], 15)
        w, d = js8.collect(w, [piece("WER 73", last=True)], 30)
        self.assertEqual([(m["text"], m["source"], m["valid"], m["snr"]) for m in d], [("EA1ABC: DL1XYZ TU 4 ANSWER 73", "EA1ABC", True, -7.0)])
        # A single piece without beginning and call sign may be noise.
        w, d = js8.collect(w, [], 60)
        self.assertEqual([(m["text"], m["valid"]) for m in d], [("… OTHER …", False)])
        self.assertEqual(w, [])

    def test_short_message_comes_at_once(self):
        w, d = js8.collect([], [piece("CT1AAA: DL1XYZ ACK -10 ", call="CT1AAA", first=True, last=True)], 0)
        self.assertEqual((w, d[0]["text"], d[0]["valid"]), ([], "CT1AAA: DL1XYZ ACK -10", True))

    def test_new_message_ends_the_old_one(self):
        w, _ = js8.collect([], [piece("EA1ABC: DL1XYZ ", call="EA1ABC", first=True)], 0)
        w, d = js8.collect(w, [piece("CT1AAA: HB IM58", call="CT1AAA", grid="IM58", first=True, last=True)], 30)
        self.assertEqual([m["text"] for m in d], ["EA1ABC: DL1XYZ …", "CT1AAA: HB IM58"])

    def test_call_signs(self):
        self.assertTrue(js8.is_call("EA8/DL1XYZ/P"))
        for s in (None, "", "@ALLCALL", "<....>", "HELLO", "123"):
            self.assertFalse(js8.is_call(s), s)


if __name__ == "__main__":
    unittest.main()
