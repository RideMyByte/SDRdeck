#!/usr/bin/env python3
"""Reads slow and hand sent Morse by looking at the strength of single tones over time.

morse.py beacons FREQ LAT LON   all radio beacons inside 256 kHz around FREQ. They send two or three
                                letters again and again, as a tone beside a steady carrier (AM).
morse.py here FREQ              the strongest keyed tone within 400 Hz around FREQ, as running text

stdin: complex float 32 at 256 kHz or 8 kHz. stdout: one JSON object per line.
"""
import collections
import json
import math
import os
import re
import sys

import numpy as np

CODE = {".-": "A", "-...": "B", "-.-.": "C", "-..": "D", ".": "E", "..-.": "F", "--.": "G", "....": "H", "..": "I", ".---": "J", "-.-": "K",
        ".-..": "L", "--": "M", "-.": "N", "---": "O", ".--.": "P", "--.-": "Q", ".-.": "R", "...": "S", "-": "T", "..-": "U", "...-": "V",
        ".--": "W", "-..-": "X", "-.--": "Y", "--..": "Z", "-----": "0", ".----": "1", "..---": "2", "...--": "3", "....-": "4", ".....": "5",
        "-....": "6", "--...": "7", "---..": "8", "----.": "9", "..--..": "?", "-..-.": "/", "-...-": "=", ".-.-.-": ".", "--..--": ",", ".-.-.": "+", "...-.-": "<SK>"}


def keyed(p):
    """On and off from power in dB, and how far both are apart. None without two clear levels."""
    lo, hi = np.percentile(p, 15), np.percentile(p, 97)
    if hi - lo < 7:
        return None
    for _ in range(4):
        mid = (lo + hi) / 2
        a, b = p[p < mid], p[p >= mid]
        if len(a) < 5 or len(b) < 5:
            return None
        lo, hi = float(np.mean(a)), float(np.mean(b))
    # Noise has one broad level with few values far up.
    if hi - lo < 7 or np.std(p[p >= (lo + hi) / 2]) > (hi - lo) / 2.2:
        return None
    return p >= (lo + hi) / 2, hi - lo


def runs(on):
    edges = np.flatnonzero(np.diff(on.astype(np.int8))) + 1
    at = np.concatenate([[0], edges, [len(on)]])
    return [[bool(on[a]), int(b - a), int(a)] for a, b in zip(at, at[1:])]


def clean(r, least):
    """Remove interruptions and crackles that are much shorter than a dot."""
    out = []
    for x in r:
        if out and (x[1] < least or out[-1][0] == x[0]):
            out[-1][1] += x[1]
        else:
            out.append(list(x))
    return out


def decode(on, dt):
    """Words as (text, start, end) in frames, and the length of a dot in seconds. None if it is no Morse."""
    r = clean(runs(on), max(1, round(0.018 / dt)))
    marks = sorted(x[1] for x in r[1:-1] if x[0])
    if len(marks) < 4:
        return None
    # Dots and dashes differ by a factor of three.
    best = None
    for k in range(1, len(marks)):
        a, b = float(np.mean(marks[:k])), float(np.mean(marks[k:]))
        e = sum((math.log(m / a)) ** 2 for m in marks[:k]) + sum((math.log(m / b)) ** 2 for m in marks[k:])
        if 2 < b / a < 4.6 and (best is None or e < best[0]):
            best = (e, a, b)
    if best is None or best[0] / len(marks) > 0.06:
        return None
    dot, limit = (best[1] + best[2] / 3) / 2, math.sqrt(best[1] * best[2])
    # The filter makes marks longer and gaps shorter by the same amount.
    blur = best[1] - dot
    words, sign, text, start, end = [], "", "", None, 0
    # The recording may begin in the middle of a word, so reading starts after the first long gap.
    first = next((i for i, x in enumerate(r) if not x[0] and x[1] + blur > 5 * dot), None)
    if first is None:
        return None
    for on_, n, at in r[first + 1:-1]:
        if on_:
            start = at if start is None else start
            sign += "-" if n > limit else "."
            end = at + n
        elif sign and n + blur > 2 * dot:
            text += CODE.get(sign, "_")
            sign = ""
            if n + blur > 5 * dot:
                words.append((text, start, end))
                text, start = "", None
    # What follows the last long gap may still go on.
    return words, dot * dt


def send(**e):
    print(json.dumps(e), flush=True)


class Spectrum:
    """Power of all tones over the last seconds, as 16 bit numbers to save memory."""

    def __init__(self, rate, size, hop, seconds):
        self.size, self.hop, self.dt = size, hop, hop / rate
        self.window = np.hanning(size).astype("f4")
        self.rows = collections.deque(maxlen=int(seconds / self.dt))
        self.rest, self.total = np.zeros(0, "c8"), 0

    def add(self, x):
        x = np.concatenate([self.rest, x])
        n = max(0, (len(x) - self.size) // self.hop + 1)
        if n:
            f = np.lib.stride_tricks.sliding_window_view(x, self.size)[::self.hop][:n] * self.window
            p = np.abs(np.fft.fftshift(np.fft.fft(f, axis=1), axes=1)) ** 2
            self.rows.extend(np.clip(200 * np.log10(p + 1e-25) + 5000, 0, 65535).astype("u2"))
            self.total += n
        self.rest = x[n * self.hop:].copy()

    def db(self):
        return np.array(self.rows).astype("f4") / 20


def read(rate, seconds):
    """Pieces of the stream; small reads, because it comes in real time."""
    need, part = int(rate * seconds) * 8, []
    while d := sys.stdin.buffer.read(need):
        yield np.frombuffer(d[:len(d) // 8 * 8], "c8")


class Directory:
    def __init__(self, lat, lon):
        self.home, self.by = (lat, lon) if lat or lon else (None, None), collections.defaultdict(list)
        try:
            with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "beacons.tsv"), encoding="utf-8") as f:
                for line in f:
                    if line[0] != "#":
                        v = line.rstrip("\n").split("\t")
                        self.by[v[0]].append((float(v[1]), float(v[2]), float(v[3]), v[4], v[5]))
        except OSError:
            pass

    def km(self, a, b):
        if self.home[0] is None:
            return None
        la, lo, lb, lp = map(math.radians, (*self.home, a, b))
        h = math.sin((lb - la) / 2) ** 2 + math.cos(la) * math.cos(lb) * math.sin((lp - lo) / 2) ** 2
        return 12742 * math.asin(math.sqrt(h))

    def find(self, ident, khz):
        """The nearest beacon with this name on about this frequency; the list has whole kHz."""
        v = [(self.km(x[1], x[2]) or 0, x) for x in self.by.get(ident, []) if abs(x[0] - khz) < 1.6]
        return min(v, default=None, key=lambda v: v[0])


def beacons(freq, lat, lon):
    rate, size, hop = 256_000, 8192, 4096
    s, book, seen = Spectrum(rate, size, hop, 60), Directory(lat, lon), {}
    width, last = rate / size, 0.0
    clock = 0.0
    for x in read(rate, 0.5):
        s.add(x)
        clock += len(x) / rate
        if clock - last < 10 or clock < 25:
            continue
        last = clock
        p = s.db()
        mean = p.mean(0)
        floor = np.array([np.median(mean[max(0, i - 60):i + 60]) for i in range(0, len(mean), 20)]).repeat(20)[:len(mean)]
        peaks = [i for i in range(50, size - 50) if mean[i] > floor[i] + 4 and mean[i] == mean[i - 3:i + 4].max()]
        found = {}
        for c in peaks:
            # North America and most of Europe use 1020 Hz, some 400 Hz; 0 is a keyed carrier.
            for tone in (1020, 400, 0):
                o = tone / width
                sides = [c + round(o), c - round(o)] if tone else [c]
                k = keyed(p[:, [b + k for b in sides for k in (-1, 0, 1)]].max(1))
                d = k and decode(k[0], s.dt)
                if not d:
                    continue
                names = collections.Counter(w for w, _, _ in d[0] if 1 < len(w) <= 4 and w.isalnum())
                if not names:
                    continue
                name, n = names.most_common(1)[0]
                # Only what comes again and again is an identification.
                if n < 3 or n < 0.6 * len(d[0]):
                    continue
                f = freq + (c - size / 2) * width
                # The tones beside the carrier carry the same name, but the carrier is the strongest.
                if name not in found or (found[name][5], found[name][0]) < (mean[c], k[1]):
                    found[name] = (k[1], f, tone, n, d[1], mean[c])
        for name, (snr, f, tone, n, dot, _) in found.items():
            key = (name, round(f / 1000))
            if clock - seen.get(key, -1e9) < 1800:
                continue
            seen[key] = clock
            e = book.find(name, f / 1000)
            f = round(f / 100) * 100
            data = {"mode": "NDB", "tone": tone, "wpm": round(1.2 / dot)}
            if e:
                km, (khz, la, lo, country, title) = e
                data.update(country=country, km=round(km) if km else None)
                send(category="beacon", source=name, name=title, lat=la, lon=lo, freq=f, snr=round(snr), valid=True, text=f"{name}: {title} ({country})" + (f", {km:.0f} km" if km else ""), data=data)
            else:
                send(category="beacon", source=name, freq=f, snr=round(snr), valid=False, text=f"{name}: unknown beacon", data=data)


def here(freq):
    rate, size, hop = 8000, 256, 64
    s, done, quiet, text = Spectrum(rate, size, hop, 20), 0, 0.0, []
    width, clock, last = rate / size, 0.0, 0.0
    reach = round(400 / width)
    sent = 0.0
    for x in read(rate, 0.25):
        s.add(x)
        clock += len(x) / rate
        if clock - last < 2 or clock < 5:
            continue
        last = clock
        p, base = s.db(), s.total - len(s.rows)
        best = None
        for i in range(size // 2 - reach, size // 2 + reach + 1):
            k = keyed(p[:, i - 1:i + 2].max(1))
            if k and (best is None or k[1] > best[1]):
                best = (*k, i)
        d = best and decode(best[0], s.dt)
        if d:
            for w, a, b in d[0]:
                if base + a > done:
                    done = base + b
                    if w.strip("_ET") or len(w) > 3:
                        text.append(w)
                        sent = clock
        line = " ".join(text)
        if text and (len(line) > 40 or clock - sent > 7):
            good = line.count("_") <= len(line) / 10
            if good:
                f = freq + (best[2] - size / 2) * width if best else freq
                call = re.search(r"\bDE ([A-Z0-9]{1,3}\d[A-Z]{1,4})\b", line)
                send(category="spot" if call else "other", source=call and call[1], name=call and call[1], freq=round(f / 10) * 10, snr=round(best[1]) if best else None, valid=True, text=line, data={"mode": "CW", "wpm": round(1.2 / d[1]) if d else None})
            text = []


def number(i):
    try:
        return float(sys.argv[i])
    except (IndexError, ValueError):
        return None


if __name__ == "__main__":
    beacons(number(2), number(3), number(4)) if sys.argv[1] == "beacons" else here(number(2))
