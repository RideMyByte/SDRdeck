#!/usr/bin/env python3
"""Text and picture modes on one channel: rtty, navtex, sitorb, psk31, psk63, dsc, sstv.

Usage: textmodes.py MODE [--pictures DIR [--live NAME]]
With --live the picture so far is kept as live-MODE-NAME.jpg; between pictures that file is empty.
stdin:  complex float 32 at 12 kHz (24 kHz audio for sstv). Text modes are centred on the signal,
        sstv on the dial frequency of upper sideband.
stdout: one event as JSON per line. Needs python3-csdr.
"""
import io
import json
import os
import re
import struct
import sys
import threading
import time

from pycsdr.modules import (Agc, Buffer, Ccir476Decoder, Ccir493Decoder, Convert, DBPskDecoder, DscDecoder, FmDemod, Lowpass,
                            SitorBDecoder, SstvDecoder, TimingRecovery, VaricodeDecoder)
from pycsdr.types import Format

from plausible import plausible, without_loop

MODE = sys.argv[1]
PICTURES = sys.argv[sys.argv.index("--pictures") + 1] if "--pictures" in sys.argv else None
LIVE = os.path.join(PICTURES, f"live-{MODE}-{sys.argv[sys.argv.index('--live') + 1]}.jpg") if PICTURES and "--live" in sys.argv else None
RATE = 12000
KEEP = []
LOCK = threading.Lock()


def event(text, valid, category="", source=None, **data):
    with LOCK:
        print(json.dumps({"category": category, "text": text, "valid": valid, "source": source, "name": source, "data": data}), flush=True)


def chain(source, *stages):
    for s in stages:
        s.setReader(source.getReader())
        source = Buffer(s.getOutputFormat())
        s.setWriter(source)
        KEEP.append((s, source))
    return source


def fsk(source, baud, shift):
    """Frequency shift keying down to soft bits."""
    return chain(source, Agc(Format.COMPLEX_FLOAT), FmDemod(), Lowpass(Format.FLOAT, baud / RATE), TimingRecovery(Format.FLOAT, round(RATE / baud), RATE / shift / 5, 10))


class Messages:
    """Cuts a stream of characters into messages. Sea and weather services frame them with ZCZC and NNNN."""

    def __init__(self, category, framed):
        self.buf, self.category, self.framed, self.last, self.named = "", category, framed, time.monotonic(), -1e9
        threading.Thread(target=self.idle, daemon=True).start()
        self.lock = threading.Lock()

    def add(self, s):
        with self.lock:
            self.last = time.monotonic()
            self.buf += s.replace("\r", "\n").replace("\0", "")
            while True:
                end = self.buf.find("NNNN")
                if end >= 0:
                    m, self.buf = self.buf[:end], self.buf[end + 4:]
                    self.message(m, True)
                elif len(self.buf) > 6000:
                    m, self.buf = self.buf, ""
                    self.message(m, False)
                elif not self.framed and len(self.buf) > 600 and self.buf.rstrip(" ")[-1:] == "\n":
                    m, self.buf = self.buf, ""
                    self.message(m, False)
                else:
                    return

    def idle(self):
        while True:
            time.sleep(5)
            with self.lock:
                if self.buf and time.monotonic() - self.last > 25:
                    m, self.buf = self.buf, ""
                    self.message(m, False)

    def message(self, m, complete):
        start = m.rfind("ZCZC")
        head = None
        if start >= 0:
            m = m[start + 4:]
            head = re.match(r"\s*([A-Z])([A-Z])(\d\d)", m)
        if MODE == "rtty":
            m, calls = without_loop(m)
            # Says now and then that the station is heard, even between its reports. Not stored.
            if calls and time.monotonic() - self.named > 1800:
                self.named = time.monotonic()
                event(f"{' '.join(calls)}: on the air, no report at the moment", True, "other")
        text = re.sub(r"[ \t]+", " ", re.sub(r"\n\s*\n+", "\n", m)).strip()
        ok = plausible(text) or start >= 0 and complete and len(text) > 20
        if not ok or len(text) < 30:
            return
        if MODE == "navtex" and head:
            kinds = {"A": "Navigational warning", "B": "Gale warning", "C": "Ice report", "D": "Search and rescue", "E": "Weather forecast", "F": "Pilot service", "L": "Navigational warning", "Z": "No messages"}
            event(f"NAVTEX {head[1]}: {text[:3800]}", True, self.category, None, station=head[1], subject=kinds.get(head[2], head[2]), number=int(head[3]))
        else:
            event(text[:3800], True, self.category)


def follow(buffer, use):
    def run():
        r = buffer.getReader()
        while (d := r.read()) is not None:
            use(bytes(d))
    threading.Thread(target=run, daemon=True).start()


class Lines:
    """Short pieces of conversation, as typed."""

    def __init__(self):
        self.buf, self.last = "", time.monotonic()

    def add(self, s):
        self.buf += s
        self.last = time.monotonic()
        if len(self.buf) > 70 and self.buf[-1] in " \n\r" or len(self.buf) > 140:
            t, self.buf = re.sub(r"\s+", " ", self.buf).strip(), ""
            words = t.split()
            # Noise decodes to short lower case letters mixed with symbols nobody types.
            strange = sum(not (c.isalnum() or c in " .,:/?!-+()'=") for c in t)
            lone = sum(len(w) == 1 for w in words) / max(1, len(words))
            mixed = any(re.search(r"[a-z][A-Z]", w) for w in words)
            if re.search(r"(?<![A-Za-z0-9])[A-Z]{1,2}\d{1,2}[A-Z]{2,4}(?![A-Za-z0-9])", t):
                self.known = time.monotonic()
            # Amateurs give their call signs; text without one nearby is most likely noise.
            near = time.monotonic() - getattr(self, "known", -999) < 180
            if near and plausible(t) and strange <= len(t) / 60 and lone < 0.25 and not mixed:
                call = re.search(r"\bDE\s+([A-Z0-9]{1,3}\d[A-Z]{1,4})\b", t.upper())
                event(t, call is not None, "spot" if call else "", call and call[1], mode=MODE.upper())


class Picture:
    """The SSTV decoder writes Windows bitmaps line by line."""

    def __init__(self, kind):
        self.b, self.kind, self.last = b"", kind, time.monotonic()
        self.lock, self.shown = threading.Lock(), 0.0
        self.show(b"")
        threading.Thread(target=self.idle, daemon=True).start()

    def idle(self):
        while True:
            time.sleep(3)
            with self.lock:
                # Stations fade or end early; half a picture is still worth keeping.
                if self.b and time.monotonic() - self.last > 12:
                    self.save()
                    self.b = b""

    def add(self, d):
        with self.lock:
            self.b, self.last = self.b + d, time.monotonic()
            while True:
                i = self.b.find(b"BM", 1)
                h = self.header(self.b)
                if h is None:
                    self.b = self.b[i:] if i > 0 and not self.b.startswith(b"BM") else self.b[-60:] if not self.b.startswith(b"BM") else self.b
                    if self.header(self.b) is None:
                        return
                    continue
                size = h[0] + h[3] * h[2]
                if len(self.b) < size:
                    if LIVE and time.monotonic() - self.shown > 2:
                        self.shown = time.monotonic()
                        if im := self.image():
                            f = io.BytesIO()
                            im[0].save(f, "JPEG", quality=75)
                            self.show(f.getvalue())
                    return
                self.save()
                self.b = self.b[size:]

    @staticmethod
    def header(b):
        if len(b) < 54 or b[:2] != b"BM":
            return None
        off, = struct.unpack_from("<I", b, 10)
        w, h = struct.unpack_from("<ii", b, 18)
        bits, comp = struct.unpack_from("<HI", b, 28)
        if not (0 < w <= 10000 and 0 < abs(h) <= 20000 and bits in (8, 24) and off < 4096):
            return None
        # These decoders do not pad lines of 24 bit pictures.
        return off, w, abs(h), w * bits // 8, bits, comp

    @staticmethod
    def show(data):
        """Replaced in one step, so nobody loads half a file."""
        if LIVE:
            os.makedirs(PICTURES, exist_ok=True)
            with open(LIVE + ".tmp", "wb") as f:
                f.write(data)
            os.replace(LIVE + ".tmp", LIVE)

    def image(self):
        """The lines so far and the height of the whole picture, or nothing if it is only noise."""
        h = self.header(self.b)
        if h is None:
            return None
        off, w, height, stride, bits, _ = h
        data = self.b[off:]
        lines = min(height, len(data) // stride)
        if lines < 40:
            return None
        import numpy as np
        from PIL import Image, ImageStat
        im = Image.frombytes("RGB", (w, lines), data[:lines * stride], "raw", "BGR") if bits == 24 else Image.frombytes("L", (w, lines), data[:lines * stride])
        # Noise is only a picture to the decoder. Averaging flattens it, while shapes stay.
        grey = im.convert("L")
        if ImageStat.Stat(grey.reduce(4)).stddev[0] < 0.45 * ImageStat.Stat(grey).stddev[0]:
            return None
        # In noise a point says nothing about the one four places further: 0.01 on air, 0.33 in a weak real picture.
        a = np.asarray(grey, np.float32)
        a = a - a.mean(1, keepdims=True)
        if (a[:, 4:] * a[:, :-4]).mean() < 0.1 * (a * a).mean():
            return None
        return im, height

    def save(self):
        self.show(b"")
        found = self.image()
        if not found or not PICTURES:
            return
        im, height = found
        name = f"{self.kind}-{time.strftime('%Y%m%d-%H%M%S', time.gmtime())}.jpg"
        os.makedirs(PICTURES, exist_ok=True)
        im.save(os.path.join(PICTURES, name), quality=82)
        event(f"{self.kind.upper()} {im.width}x{im.height}", im.height > height * 0.5, "picture", None, image=name, mode=self.kind.upper())


iq = Buffer(Format.COMPLEX_FLOAT)
audio = None
if MODE == "rtty":
    import numpy as np
    from baudot import Baudot
    # Services differ in which tone means 1. Only one of the two gives readable text.
    ms, tones = [Messages("weather", False), Messages("weather", False)], Baudot(450 if "--wide" in sys.argv else 85)
elif MODE in ("navtex", "sitorb"):
    m = Messages("weather", MODE == "navtex")
    follow(chain(fsk(iq, 100, 170), SitorBDecoder(), Ccir476Decoder()), lambda d: m.add(d.decode("ascii", "replace")))
elif MODE in ("psk31", "psk63"):
    baud = 31.25 if MODE == "psk31" else 62.5
    m = Lines()
    follow(chain(iq, Lowpass(Format.COMPLEX_FLOAT, baud / RATE), Agc(Format.COMPLEX_FLOAT), TimingRecovery(Format.COMPLEX_FLOAT, round(RATE / baud) & ~3, 0.5, 2), DBPskDecoder(), VaricodeDecoder()), lambda d: m.add(d.decode("latin1")))
elif MODE == "dsc":
    def dsc(d):
        for l in d.decode("utf-8", "replace").splitlines():
            try:
                j = json.loads(l)
            except ValueError:
                continue
            if "data" not in j and "src" in j:
                event(" ".join(str(j[k]) for k in ("format", "category", "src", "dst", "id", "distress") if k in j), True, "ship", str(j["src"]), **j)
    follow(chain(fsk(iq, 100, 170), Ccir493Decoder(), DscDecoder()), dsc)
elif MODE == "sstv":
    p = Picture(MODE)
    audio = Buffer(Format.FLOAT)
    follow(chain(audio, SstvDecoder(24000, 0)), p.add)
else:
    sys.exit("unknown mode")

target, unit = (audio, 4) if audio else (iq, 8)
rest = b""
while d := sys.stdin.buffer.read1(8192):
    rest += d
    n = len(rest) // unit * unit
    if MODE == "rtty":
        for m, t in zip(ms, tones.feed(np.frombuffer(rest[:n], np.complex64))):
            if t:
                m.add(t)
    else:
        target.write(rest[:n])
    rest = rest[n:]
time.sleep(1)
if MODE == "sstv":
    with p.lock:
        p.save()
elif MODE in ("rtty", "navtex", "sitorb"):
    for x in ms if MODE == "rtty" else [m]:
        x.message(x.buf, False)
sys.stdout.flush()
os._exit(0)
