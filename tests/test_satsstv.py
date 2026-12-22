"""Sends a picture in Robot 36 over FM with noise and looks whether it comes back."""
import importlib.util, json, subprocess, sys, tempfile, unittest
from pathlib import Path
import numpy as np

HERE = Path(__file__).parent.parent
RATE = 48000


def robot36(rgb):
    """Tones as (frequency, milliseconds); Y on every line, red and blue difference in turns."""
    r, g, b = (rgb[..., i].astype(float) for i in range(3))
    y = 16 + (65.738 * r + 129.057 * g + 25.064 * b) / 256
    ry, by = 128 + (112.439 * r - 94.154 * g - 18.285 * b) / 256, 128 + (-37.945 * r - 74.494 * g + 112.439 * b) / 256
    out = [(1900, 300), (1200, 10), (1900, 300), (1200, 30)]
    code = [8 >> i & 1 for i in range(7)]
    out += [(1100 if v else 1300, 30) for v in code + [sum(code) % 2]] + [(1200, 30)]
    tone = lambda v: 1500 + v * 800 / 255
    for i in range(240):
        out += [(1200, 9), (1500, 3)] + [(tone(v), 88 / 320) for v in y[i]] + [(1500 if i % 2 == 0 else 2300, 4.5), (1900, 1.5)]
        out += [(tone(v), 44 / 160) for v in (ry if i % 2 == 0 else by)[i].reshape(160, 2).mean(1)]
    return out


def signal(rgb, snr, seed=1):
    tones = robot36(rgb)
    ends = np.cumsum([t for _, t in tones]) / 1000
    n = int(ends[-1] * RATE)
    f = np.array([f for f, _ in tones])[np.minimum(np.searchsorted(ends, np.arange(n) / RATE, side="right"), len(tones) - 1)]
    audio = np.concatenate([np.zeros(RATE), np.sin(2 * np.pi * np.cumsum(f) / RATE), np.zeros(RATE * 2)])
    rng = np.random.default_rng(seed)
    x = np.exp(2j * np.pi * np.cumsum(audio * 3500 + 400) / RATE)
    # The ratio counts in 15 kHz, the width of the channel.
    x += (rng.standard_normal(len(x)) + 1j * rng.standard_normal(len(x))) / 2 ** 0.5 * (RATE / 15000) ** 0.5 * 10 ** (-snr / 20)
    out = np.empty(2 * len(x))
    out[::2], out[1::2] = x.real, x.imag
    return (out * 4000).clip(-32768, 32767).astype("<i2").tobytes()


@unittest.skipUnless(importlib.util.find_spec("pycsdr"), "python3-csdr is not here")
class Pictures(unittest.TestCase):
    def picture(self, snr):
        rgb = np.zeros((240, 320, 3), "u1")
        rgb[:, :107], rgb[:, 107:214], rgb[:, 214:] = (220, 40, 40), (40, 200, 60), (50, 60, 220)
        rgb[80:160, 120:200] = 255
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "signal.cs16").write_bytes(signal(rgb, snr))
            r = subprocess.run([sys.executable, HERE / "plugins/helpers/satsstv.py", "--again", f"{d}/signal.cs16", d], capture_output=True, text=True, timeout=300)
            files = [f for f in Path(d).glob("*.jpg") if not f.stem.endswith("-clean")]
            self.assertEqual(len(files), 1, r.stdout + r.stderr[-800:])
            self.assertIn("file", json.loads(r.stdout.splitlines()[0])["data"])
            from PIL import Image
            error = lambda f: np.abs(np.asarray(Image.open(f).convert("RGB").resize((320, 240))).astype(float)[20:220] - rgb[20:220]).mean()
            raw, less = error(files[0]), error(files[0].with_name(files[0].stem + "-clean.jpg"))
        self.assertLess(less, raw + 2, "the clean version must not be worse")
        return raw

    def test_clear_picture(self):
        self.assertLess(self.picture(25), 30)

    def test_weak_picture(self):
        self.assertLess(self.picture(12), 45)

    def test_noise_gives_no_picture(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "signal.cs16").write_bytes((np.random.default_rng(2).standard_normal(RATE * 80) * 4000).clip(-32768, 32767).astype("<i2").tobytes())
            subprocess.run([sys.executable, HERE / "plugins/helpers/satsstv.py", "--again", f"{d}/signal.cs16", d], capture_output=True, timeout=300)
            self.assertEqual(list(Path(d).glob("*.jpg")), [])


if __name__ == "__main__":
    unittest.main()
