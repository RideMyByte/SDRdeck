#!/usr/bin/env python3
"""Finds radio teletype in a signal nobody has described, and reads it.

stdin:  complex float 32 at 12 kHz, centred roughly on the signal
stdout: one JSON object per line

First the two tones: steady, equally strong and a usual distance apart. Then every usual speed is tried in both
directions. Noise and other modes give letters as well, but their stop bits are only right by chance.
"""
import json
import re
import sys

import numpy as np

from baudot import RATE, Baudot
from plausible import plausible

SHIFTS = (170, 200, 85, 425, 450, 850)
SPEEDS = (45.45, 50, 75)
SEARCH = 1000  # Hz to either side
LISTEN = 8 * RATE
# Characters before a decision, and the share of them with a right stop bit.
ENOUGH, SURE = 40, 0.9
# So many characters without that, and the search starts again.
LOST = 60
CALL = re.compile(r"(?<![A-Z0-9])(?:[A-Z]{1,2}|\d[A-Z])\d{1,2}[A-Z]{1,4}(?![A-Z0-9])")


def tones(x):
    """Centre and distance of the two tones, or None."""
    n = 4096
    w = np.hanning(n)
    p = np.mean([np.abs(np.fft.fft(x[i:i + n] * w)) ** 2 for i in range(0, len(x) - n + 1, n // 2)], 0)
    f = np.fft.fftfreq(n, 1 / RATE)
    noise = np.median(p[np.abs(f) < 1200]) + 1e-20
    c = np.concatenate((np.zeros(1), np.cumsum(np.fft.fftshift(p))))
    step = RATE / n

    def power(a, b):
        i, j = int(round(a / step)) + n // 2, int(round(b / step)) + n // 2
        return (c[j + 1] - c[i]) / (j + 1 - i) / noise

    best = None
    for shift in SHIFTS:
        for o in np.arange(-SEARCH, SEARCH + 1, 6.0):
            lo, hi = o - shift / 2, o + shift / 2
            a, b = power(lo - 15, lo + 15), power(hi - 15, hi + 15)
            # Between the tones and beside them there has to be less than on them.
            beside = max(power(lo - 90, lo - 55), power(hi + 55, hi + 90), power(o - 10, o + 10) if shift > 100 else 0)
            weak = min(a, b)
            if weak > 6 and max(a, b) < 12 * weak and weak > 2.5 * beside and (best is None or weak > best[0]):
                best = weak, float(o), shift
    return best and best[1:]


class Trial:
    """One speed. Counts for both directions how many letters end as they should."""

    def __init__(self, shift, speed):
        self.speed, self.d = speed, Baudot(shift, speed, True)
        self.text = ["", ""]

    def feed(self, x):
        self.text = [a + b for a, b in zip(self.text, self.d.feed(x))]

    def quality(self, n):
        r = self.d.readers[n]
        return r.good / r.seen if r.seen >= ENOUGH else 0.0


def message(text, last):
    """What is worth telling: a text with a call sign or in a language. `last` is the last call sign."""
    t = re.sub(r"\s+", " ", text).strip()
    letters = re.sub(r"[^A-Z0-9]", "", t)
    # Between two messages many stations send the same letter all the time.
    if len(letters) < 8 or len(set(letters)) < 5:
        return None
    named = re.search(r"\bDE\s+(" + CALL.pattern + ")", t)
    calls = CALL.findall(t)
    call = named[1] if named else next((c for c in calls if calls.count(c) > 1), None)
    if not call and not calls and not last and not plausible(t):
        return None
    return t, call


class Teletype:
    def __init__(self, tell):
        self.tell, self.x, self.phase, self.last = tell, np.zeros(0, np.complex64), 0.0, None
        self.restart()

    def restart(self):
        self.trials, self.offset, self.shift, self.read = [], 0.0, 0, None

    def mix(self, x):
        t = (self.phase + np.arange(len(x)) * self.offset / RATE) % 1.0
        self.phase = (self.phase + len(x) * self.offset / RATE) % 1.0
        return (x * np.exp(-2j * np.pi * t)).astype(np.complex64)

    def feed(self, x):
        if not self.trials:
            self.x = np.concatenate((self.x, x))
            if len(self.x) < LISTEN:
                return
            found = tones(self.x[-LISTEN:])
            x, self.x = self.x[-LISTEN:], self.x[-LISTEN // 2:]
            if not found:
                return
            self.offset, self.shift = found
            self.trials, self.x = [Trial(self.shift, s) for s in SPEEDS], np.zeros(0, np.complex64)
        x = self.mix(x)
        for t in self.trials:
            t.feed(x)
        self.decide()

    def decide(self):
        if self.read is None:
            best = max(((t.quality(n), i, n) for i, t in enumerate(self.trials) for n in (0, 1)))
            if best[0] >= SURE:
                self.trials, self.read = [self.trials[best[1]]], best[2]
            elif all(r.seen > LOST for t in self.trials for r in t.d.readers):
                self.restart()
            return
        t = self.trials[0]
        r = t.d.readers[self.read]
        if r.seen > LOST:
            if r.good / r.seen < 0.7:
                self.flush()
                self.restart()
                return
            r.seen, r.good = r.seen / 2, r.good / 2
        s = t.text[self.read]
        if len(s) > 70 and s[-1] in " \n" or len(s) > 140:
            self.flush()

    def flush(self):
        if self.read is None:
            return
        t = self.trials[0]
        m, t.text = message(t.text[self.read], self.last), ["", ""]
        if m:
            self.last = m[1] or self.last
            self.tell(m[0], m[1], t.speed, self.shift, self.offset)


def tell(text, call, speed, shift, offset):
    print(json.dumps({"category": "spot" if call else "", "text": text, "valid": True, "source": call, "name": call,
                      "data": {"mode": "RTTY", "baud": speed, "shift": shift, "offset": round(offset)}}), flush=True)


def main():
    t, rest = Teletype(tell), b""
    while d := sys.stdin.buffer.read(RATE * 8 // 2):
        rest += d
        n = len(rest) // 8 * 8
        t.feed(np.frombuffer(rest[:n], np.complex64))
        rest = rest[n:]
    t.flush()


if __name__ == "__main__":
    main()
