import contextlib, importlib.util, io, os, sqlite3, tempfile, time, unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("nightly", Path(__file__).parent.parent / "packaging/nightly.py")
nightly = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nightly)


class Recordings(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = Path(self.tmp.name)
        self.now = time.time()
        c = sqlite3.connect(self.data / "sdrdeck.db")
        c.execute("CREATE TABLE recordings (id INTEGER PRIMARY KEY, name TEXT, freq REAL, mode TEXT, start INTEGER, end INTEGER, status TEXT, keep INTEGER NOT NULL DEFAULT 0)")
        # 1 nothing decoded, 2 decoded, 3 decoded long ago, 4 running, 5 stale entry
        for id, age, status in [(1, 1, "done"), (2, 1, "done"), (3, 100, "done"), (4, -0.01, "running")]:
            c.execute("INSERT INTO recordings VALUES (?,?,0,'nfm',0,?,?,0)", [id, f"r{id}", int((self.now - age * 86400) * 1000), status])
            self.file(f"{id}/signal.cadu")
            self.file(f"{id}/log.txt")
        for id in (2, 3):
            self.file(f"{id}/MSU-MR/image.png")
        self.file("1/MSU-MR/empty.png", b"")
        for name, age in [("77", 3), ("78", 0), ("notes", 3)]:
            self.file(f"{name}/x")
            t = self.now - age * 86400
            os.utime(self.data / "recordings" / name, (t, t))
        c.commit()
        c.close()

    def tearDown(self):
        nightly.DRY = False
        self.tmp.cleanup()

    def file(self, name, content=b"x"):
        p = self.data / "recordings" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(content)

    def clean(self):
        with contextlib.redirect_stdout(io.StringIO()):
            nightly.recordings(self.data, 90, 2, self.now)
        c = sqlite3.connect(self.data / "sdrdeck.db")
        ids = [r[0] for r in c.execute("SELECT id FROM recordings ORDER BY id")]
        c.close()
        return ids, sorted(str(p.relative_to(self.data / "recordings")) for p in (self.data / "recordings").rglob("*") if p.is_file())

    def test_only_results_and_the_running_one_stay(self):
        ids, files = self.clean()
        self.assertEqual(ids, [1, 2, 4])
        self.assertEqual(files, ["1/MSU-MR/empty.png", "1/log.txt", "2/MSU-MR/image.png", "2/log.txt", "4/log.txt", "4/signal.cadu", "78/x", "notes/x"])

    def test_dry_run_changes_nothing(self):
        nightly.DRY = True
        ids, files = self.clean()
        self.assertEqual((ids, len(files)), ([1, 2, 3, 4], 14))

    def test_a_weak_signal_stays_for_two_days(self):
        self.file("1/signal.cs16")
        self.assertIn("1/signal.cs16", self.clean()[1])
        self.now += 2 * 86400
        self.assertNotIn("1/signal.cs16", self.clean()[1])

    def test_what_is_kept_for_good_stays(self):
        c = sqlite3.connect(self.data / "sdrdeck.db")
        c.execute("UPDATE recordings SET keep=1 WHERE id=3")
        c.commit()
        c.close()
        ids, files = self.clean()
        self.assertIn(3, ids)
        self.assertIn("3/MSU-MR/image.png", files)

    def test_reboot_only_for_the_system(self):
        self.assertEqual(nightly.outdated("NEEDRESTART-KSTA: 1\nNEEDRESTART-SVC: sdrdeck-edge.service"), (None, ["sdrdeck-edge.service"]))
        self.assertIn("ssh", nightly.outdated("NEEDRESTART-KSTA: 1\nNEEDRESTART-SVC: sdrdeck-edge.service\nNEEDRESTART-SVC: ssh.service")[0])
        self.assertEqual(nightly.outdated("NEEDRESTART-KSTA: 3")[0], "new kernel")

    def test_a_recording_that_starts_soon(self):
        t = time.time()
        for start, end, expected in [(t + 300, t + 900, True), (t + 3600, t + 4000, False), (t - 900, t - 10, False)]:
            (self.data / "next-recording").write_text(f"{start * 1000:.0f} {end * 1000:.0f}\n")
            self.assertEqual(nightly.soon(self.data), expected)

    def test_a_running_recording_is_seen_until_its_end(self):
        self.assertTrue(nightly.recording(self.data, self.now))
        self.assertFalse(nightly.recording(self.data, self.now + 86400))


if __name__ == "__main__":
    unittest.main()
