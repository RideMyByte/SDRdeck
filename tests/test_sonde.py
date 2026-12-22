"""Balloon helper: choosing the decoder, and recognising an artificial signal if dft_detect is installed."""
import importlib.util
import pathlib
import shutil

import numpy as np

spec = importlib.util.spec_from_file_location("sonde", pathlib.Path(__file__).parent.parent / "plugins/helpers/sonde.py")
sonde = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sonde)
HEADER = "0000100001101101010100111000100001000100011010010100100000011111"


def signal(snr_db, seconds=6, rate=sonde.RATE):
    """Frames with the start of an RS41 and random content; snr in 10 kHz."""
    rng = np.random.default_rng(1)
    bits = []
    for _ in range(seconds):
        bits += [0, 1] * 160 + [int(c) for c in HEADER] + list(rng.integers(0, 2, 4800 - 320 - 64))
    b = np.array(bits) * 2.0 - 1
    x = np.repeat(b, rate // 4800)
    g = np.exp(-0.5 * (np.arange(-40, 41) / 7) ** 2)
    z = np.exp(2j * np.pi * np.cumsum(np.convolve(x, g / g.sum(), "same") * 2400 + 600) / rate)
    p = 10 ** (-snr_db / 10) * rate / 10000
    z = (z + np.sqrt(p / 2) * (rng.normal(size=len(z)) + 1j * rng.normal(size=len(z)))) * 0.05
    return np.column_stack([z.real, z.imag]).astype("<f4").tobytes()


def test_kind():
    assert sonde.kind("sample: 1\nRS41: 0.93\n") == ("RS41", False)
    assert sonde.kind("DFM9: -0.81\nM10: 0.7\n") == ("DFM", True)
    assert sonde.kind("IMET1AB: 0.9\nnothing\nIF: x\n") is None
    assert sonde.kind("") is None


def test_command():
    assert sonde.command("DFM", True)[-1] == "-i"
    assert "-i" not in sonde.command("RS41", True) + sonde.command("DFM", False)
    assert all("96000" in c and "--json" in c for c in sonde.KINDS.values())


def test_detect():
    if not shutil.which("dft_detect"):
        return
    assert sonde.detect(signal(12)) == ("RS41", False)
    assert sonde.detect(signal(-20)) is None


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print(name, "ok")
