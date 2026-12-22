"""Sends four minutes of a generated DCF77 signal and looks whether the time is read and handed to chrony."""
import json, os, socket, struct, subprocess, sys, tempfile, unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
import numpy as np

HERE = Path(__file__).parent.parent
RATE = 2000


def bits(t, summer=False):
    """The 59 bits announcing minute `t` (local time)."""
    def bcd(v, n):
        return [(v % 10 >> i) & 1 for i in range(4)][:n] + [(v // 10 >> i) & 1 for i in range(4)][: max(0, n - 4)]
    b = [0] * 59
    b[17], b[18], b[20] = int(summer), int(not summer), 1
    b[21:28] = bcd(t.minute, 7); b[28] = sum(b[21:28]) % 2
    b[29:35] = bcd(t.hour, 6); b[35] = sum(b[29:35]) % 2
    b[36:42] = bcd(t.day, 6); b[42:45] = bcd(t.isoweekday(), 3); b[45:50] = bcd(t.month, 5); b[50:58] = bcd(t.year - 2000, 8)
    b[58] = sum(b[36:58]) % 2
    return b


def signal(start, minutes):
    """Carrier at full strength, at 15 % for 0.1 s (0) or 0.2 s (1) at each second; second 59 stays full."""
    out = [np.ones(RATE, np.complex64)]  # second 59 before the first minute
    for m in range(minutes):
        for v in bits(start + timedelta(minutes=m)):
            s = np.ones(RATE, np.complex64)
            s[: RATE // 10 * (2 if v else 1)] = 0.15
            out.append(s)
        out.append(np.ones(RATE, np.complex64))
    rng = np.random.default_rng(1)
    x = np.concatenate(out)
    return (x + 0.02 * (rng.standard_normal(x.size) + 1j * rng.standard_normal(x.size))).astype(np.complex64)


class Dcf77(unittest.TestCase):
    def test_minutes_are_read_and_sure_ones_set_the_clock(self):
        start = datetime(2026, 12, 22, 10, 50)
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "chrony.sock")
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
            sock.bind(path)
            sock.settimeout(1)
            r = subprocess.run([sys.executable, str(HERE / "plugins/helpers/dcf77.py")], input=signal(start, 4).tobytes(),
                               capture_output=True, timeout=60, env={**os.environ, "SDRDECK_CHRONY_SOCKET": path})
            lines = [json.loads(x) for x in r.stdout.decode().splitlines()]
            samples = []
            try:
                while True:
                    samples.append(struct.unpack("@qqdiiii", sock.recv(64)))
            except socket.timeout:
                pass
        self.assertGreaterEqual(len(lines), 3, r.stderr.decode()[-500:])
        self.assertEqual(lines[0]["text"], "2026-12-22 10:50 CET")
        self.assertEqual(lines[1]["text"], "2026-12-22 10:51 CET")
        # The first minute alone could be a mistake; every following one is handed on.
        self.assertFalse(lines[0]["data"]["set_clock"])
        self.assertTrue(all(x["data"]["set_clock"] for x in lines[1:]))
        self.assertEqual(len(samples), len(lines) - 1)
        self.assertTrue(all(s[-1] == 0x534F434B for s in samples))
        # Offset = true time minus local time; 10:51 CET is 09:51 UTC.
        minute = datetime(2026, 12, 22, 9, 51, tzinfo=timezone.utc).timestamp()
        self.assertAlmostEqual(samples[0][2], minute - (samples[0][0] + samples[0][1] / 1e6), delta=0.01)


if __name__ == "__main__":
    unittest.main()
