import random, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "plugins/helpers"))
from plausible import plausible, without_loop

LOOP = "RYRYRYRYRYRYRYRYRYRYRYRYRYRY\n\nCQ CQ CY DE DDKBZ DDH7 DDK9\n\nFREQUENCIES  PDTDAGKHZ   7646 KHZ   10100.8 KHZ\n\nRYRYRYRYRYRYRYRYRYRYRYRY\n"


class Text(unittest.TestCase):
    def test_tables_with_hardly_any_vowels(self):
        self.assertTrue(plausible("MO 21. 12Z: W 3 0.5 M\nMI 23. 12Z: SW-W 4-5 1 M\nDO 24. 00Z: SW 6 8 2.5 M\nDO 24. 12Z: SW-W 6 7-8 2.5 M\nFR 25. 00Z: W 5 1 M"))
        self.assertTrue(plausible("AAXX 20061\n" + "10147 41480 72308 10062 20051 30104 40112 57005 " * 3))

    def test_language(self):
        self.assertTrue(plausible("GALE WARNING NORTH SEA\nGERMAN BIGHT SOUTHWEST 8 INCREASING 9"))

    def test_noise(self):
        # Random five bit codes, as the decoder turns them into letters and figures.
        letters, figures = "\0E\nA SIU\rDRJNFCKTZLWHYPBOQG\1MXV\2", "\x003\n- '87\r\x054\7,#:(5+)2#6019?#\1./=\2"
        r, hits = random.Random(1), 0
        for _ in range(3000):
            table, out = letters, []
            for _ in range(700):
                c = table[r.randrange(32)]
                if c in "\1\2":
                    table = figures if c == "\1" else letters
                elif c != "\0":
                    out.append(c)
            hits += plausible("".join(out).replace("\r", "\n"))
        self.assertLess(hits, 15)

    def test_the_loop_is_no_report(self):
        rest, calls = without_loop(LOOP * 3)
        self.assertEqual((rest.strip(), calls), ("", ["DDH7", "DDK9"]))
        report = "MO 21. 12Z: W 3 0.5 M\nMI 23. 12Z: SW-W 4-5 1 M"
        self.assertEqual(without_loop(LOOP + report)[0].strip(), report)
        self.assertEqual(without_loop(report), (report, []))


if __name__ == "__main__":
    unittest.main()
