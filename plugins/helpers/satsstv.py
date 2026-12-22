#!/usr/bin/env python3
"""Pictures (SSTV) that satellites send on an FM channel.

usage: satsstv.py CATALOGUE_NUMBER FREQUENCY FOLDER < IQ data, 16 bit, 48 kHz
       satsstv.py --again SIGNAL FOLDER   looks for pictures in a stored signal"""
import json, shutil, subprocess, sys
from pathlib import Path
import numpy as np
from scipy.ndimage import gaussian_filter, median_filter
from scipy.signal import firwin, lfilter

HERE = Path(__file__).resolve().parent
RATE = 48000


class Fm:
    """FM to sound at 24 kHz, in blocks of any size."""

    def __init__(self):
        # Tried on a real pass: wider lets in more noise, narrower cuts the signal.
        self.channel, self.sound = firwin(97, 4500, fs=RATE), firwin(129, 3200, fs=RATE)
        self.a, self.b = np.zeros(96, "c8"), np.zeros(128)
        self.last, self.odd, self.rest = 1 + 0j, 0, b""

    def feed(self, data):
        data = self.rest + data
        n = len(data) // 4 * 4
        self.rest = data[n:]
        x = np.frombuffer(data[:n], "<i2").astype("f4").view("c8")
        if not len(x):
            return b""
        y, self.a = lfilter(self.channel, 1, x, zi=self.a)
        d = np.angle(y * np.conj(np.r_[self.last, y[:-1]])) / np.pi * 4
        self.last = y[-1]
        s, self.b = lfilter(self.sound, 1, d, zi=self.b)
        out = s[self.odd::2]
        self.odd = (self.odd + len(s)) % 2
        return out.astype("<f4").tobytes()


def clean(path):
    """A second version with less noise next to the picture as received."""
    from PIL import Image
    y, *colours = [np.asarray(c).astype("f4") for c in Image.open(path).convert("YCbCr").split()]
    # Weak reception gives single wrong points; the eye needs less detail in colours than in brightness.
    near, wide = median_filter(y, (3, 3)), median_filter(y, (3, 5))
    parts = [np.where(abs(y - wide) > 28, wide, 0.35 * y + 0.65 * near)] + [gaussian_filter(median_filter(c, (7, 9)), 1.2) for c in colours]
    Image.merge("YCbCr", [Image.fromarray(p.clip(0, 255).astype("u1")) for p in parts]).convert("RGB").save(path.with_name(path.stem + "-clean.jpg"), quality=90)


def main(source, folder):
    fm, n = Fm(), 0
    child = subprocess.Popen([sys.executable, str(HERE / "textmodes.py"), "sstv", "--pictures", str(folder)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=False)
    import threading

    def lines():
        # The pictures belong to the recording, not to the gallery of single pictures.
        for l in child.stdout:
            try:
                e = json.loads(l)
            except ValueError:
                continue
            if e["data"].get("image"):
                try:
                    clean(Path(folder) / e["data"]["image"])
                except (OSError, ValueError) as error:
                    print(f"no clean version: {error}", file=sys.stderr)
            print(json.dumps({"category": "satellite", "valid": True, "text": e["text"], "data": {"file": e["data"].get("image")}}), flush=True)

    t = threading.Thread(target=lines, daemon=True)
    t.start()
    while d := source.read(19200):
        child.stdin.write(fm.feed(d))
        child.stdin.flush()
    child.stdin.close()
    child.wait()
    t.join(20)


if __name__ == "__main__":
    if sys.argv[1] == "--again":
        signal, folder = Path(sys.argv[2]), Path(sys.argv[3])
        with open(signal, "rb") as f:
            main(f, folder)
        # A satellite that sends no pictures at the moment may still send data.
        known = signal.parent / "satellite.json"
        if known.exists() and shutil.which("gr_satellites"):
            subprocess.run([sys.executable, str(HERE / "satellite.py"), "--again", str(signal), str(folder)])
    else:
        number, freq, folder = sys.argv[1], sys.argv[2], Path(sys.argv[3])
        (folder / "satellite.json").write_text(json.dumps([number, freq, str(RATE)]))
        main(sys.stdin.buffer, folder)
