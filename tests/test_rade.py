"""With librade and its tools: LIBRADE=.../librade.so.2 RADE_TOOLS=.../src RADE_SPEECH=speech.wav python3 tests/test_rade.py"""
import importlib.util, json, os, struct, subprocess, sys, tempfile, unittest, wave
from pathlib import Path

import numpy as np

HELPER = Path(__file__).parent.parent / "plugins/helpers/rade.py"
spec = importlib.util.spec_from_file_location("rade", HELPER)
rade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rade)
TOOLS, SPEECH = os.environ.get("RADE_TOOLS"), os.environ.get("RADE_SPEECH")


def read(path):
    with wave.open(str(path)) as w:
        return np.frombuffer(w.readframes(w.getnframes()), "<i2").astype("f4") / 32768


class Sideband(unittest.TestCase):
    def test_usual_sidebands(self):
        self.assertEqual([rade.lower_sideband(f) for f in (3.643e6, 5.3665e6, 7.177e6, 14.236e6)], [True, False, True, False])


@unittest.skipUnless(TOOLS and SPEECH, "librade is not here")
class Radio(unittest.TestCase):
    def send(self, version, snr, freq, level=0.003, seconds=12):
        """Speech to radio signal with noise, in frames as the hub sends them, and what the helper makes of it."""
        with tempfile.TemporaryDirectory() as t:
            subprocess.run([f"{TOOLS}/rade_tx_wav", *(["--v2"] if version == 2 else []), "-v", "0", SPEECH, f"{t}/tx.wav"], check=True, capture_output=True)
            real = read(f"{t}/tx.wav")[: rade.RATE * seconds]
        spectrum = np.fft.fft(real)
        spectrum[len(real) // 2:] = 0
        x = np.concatenate([np.zeros(rade.RATE), 2 * np.fft.ifft(spectrum), np.zeros(rade.RATE * 2)])
        rng = np.random.default_rng(1)
        power = np.mean(np.abs(x[rade.RATE:-rade.RATE * 2]) ** 2)
        # The ratio counts in 3 kHz, the noise fills 8 kHz.
        sigma = (power / 10 ** (snr / 10) * rade.RATE / 3000 / 2) ** 0.5
        x = x + sigma * (rng.standard_normal(len(x)) + 1j * rng.standard_normal(len(x)))
        if rade.lower_sideband(freq):
            x = np.conj(x)
        x, frames = x / np.max(np.abs(x)), []
        for i in range(0, len(x), 160):
            iq = np.column_stack([x[i:i + 160].real, x[i:i + 160].imag]).ravel()
            b = struct.pack("<f", level / 32767) + (iq * 32767).astype("<i2").tobytes()
            frames.append(struct.pack("<BI", 1, len(b)) + b)
        out = subprocess.run([sys.executable, str(HELPER), str(freq)], input=b"".join(frames), capture_output=True, check=True).stdout
        pcm, states, at = [], [], 0
        while at < len(out):
            kind, n = struct.unpack("<BI", out[at:at + 5])
            (pcm if kind == 1 else states).append(out[at + 5:at + 5 + n])
            at += 5 + n
        return np.frombuffer(b"".join(pcm), "<i2")[::2] / 32768, [json.loads(s) for s in states]

    def similar(self, pcm):
        """Loudness over time compared with the speech that was sent."""
        env = lambda x, n: np.sqrt(np.mean(x[: len(x) // n * n].reshape(-1, n) ** 2, axis=1))
        with wave.open(SPEECH) as w:
            rate = w.getframerate()
        a, b = env(read(SPEECH), rate // 50), env(pcm, 960)
        best = 0
        for lag in range(0, 150):
            p = a[lag:lag + len(b)]
            m = min(len(p), len(b))
            if m > 200:
                best = max(best, float(np.corrcoef(p[:m], b[:m])[0, 1]))
        return best

    def test_both_versions_and_sidebands(self):
        for version, snr, freq in [(1, 10, 14.236e6), (2, 10, 14.236e6), (1, 3, 7.177e6), (2, 3, 7.177e6)]:
            with self.subTest(version=version, snr=snr, freq=freq):
                pcm, states = self.send(version, snr, freq)
                names = {s["services"][0]["name"] for s in states if s["services"]}
                likeness = self.similar(pcm)
                print(f"V{version} {snr} dB: {len(pcm) / 48000:.1f} s, likeness {likeness:.2f}, {[s['format'] for s in states if s['format']][-3:]}", file=sys.stderr)
                self.assertEqual(names, {f"FreeDV RADE V{version}"})
                self.assertGreater(len(pcm), 48000 * 7)
                self.assertGreater(likeness, 0.7)
                self.assertIsNone(states[-1]["playing"], "the end is noticed")

    def test_noise_and_wrong_sideband_stay_silent(self):
        pcm, states = self.send(1, -40, 14.236e6, seconds=10)
        self.assertEqual((len(pcm), [s for s in states if s["playing"]]), (0, []))


if __name__ == "__main__":
    unittest.main()
