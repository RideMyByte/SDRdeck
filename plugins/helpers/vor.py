#!/usr/bin/env python3
"""Reads VOR, the rotating radio beacons of aviation between 108 and 118 MHz.

vor.py FREQ LAT LON   stdin: complex float 32 at 48 kHz around the carrier. stdout: JSON.

A VOR sends 30 Hz twice: once the same in all directions and once turning like the beam of a lighthouse. The
difference between the two is the direction in which the receiver lies, seen from the beacon and counted from
magnetic north. A Morse tone of 1020 Hz carries the name.
"""
import collections
import json
import math
import sys

import numpy as np

from morse import Directory, decode, keyed, read

RATE = 48_000
SUB = 9960.0


def measure(x):
    """Radial in degrees, depth of both 30 Hz signals and of the subcarrier, from some seconds of signal."""
    n = len(x)
    # Whole turns only, so that the carrier does not leak into 30 Hz.
    n -= n % (RATE // 30)
    env = np.abs(x[:n]).astype("f8")
    level = env.mean()
    if level <= 0:
        return None
    env = env / level - 1
    t = np.arange(n) / RATE
    turn = np.exp(-2j * np.pi * 30 * t)
    am = 2 * np.mean(env * turn)
    # The subcarrier by itself: shifted to zero and everything beyond 1.5 kHz removed, without delay.
    f = np.fft.fft(env * np.exp(-2j * np.pi * SUB * t))
    f[np.abs(np.fft.fftfreq(n, 1 / RATE)) > 1500] = 0
    sub = np.fft.ifft(f)
    depth = 2 * np.abs(sub).mean()
    step = np.angle(sub[1:] * np.conj(sub[:-1])) * RATE / (2 * np.pi)
    # The difference belongs to the middle of two samples.
    fm = 2 * np.mean(step * turn[:-1] * np.exp(-1j * np.pi * 30 / RATE))
    radial = math.degrees(np.angle(fm) - np.angle(am)) % 360
    return radial, abs(am), abs(fm), depth


def good(m):
    """A VOR has 30 % at 30 Hz, 30 % subcarrier and 480 Hz of deviation."""
    return m is not None and 0.1 < m[1] < 0.6 and 250 < m[2] < 700 and 0.1 < m[3] < 0.6


def tone(x):
    """Strength of the 1020 Hz tone every 10 ms, in dB."""
    env = np.abs(x)
    env = env / max(1e-12, float(env.mean())) - 1
    y = env * np.exp(-2j * np.pi * 1020 * np.arange(len(env)) / RATE)
    w = np.hanning(1440)
    rows = np.lib.stride_tricks.sliding_window_view(y, 1440)[::480]
    return 20 * np.log10(np.abs(rows @ w) / w.sum() + 1e-5)


def ident(p):
    k = keyed(p)
    d = k and decode(k[0], 0.01)
    if not d:
        return None
    names = collections.Counter(w for w, _, _ in d[0] if 2 <= len(w) <= 3 and w.isalpha())
    v = names.most_common(1)
    return v[0] if v and v[0][1] >= 2 else None


def bearing(a, b, c, d):
    """Direction from one place to another, from true north."""
    a, b, c, d = map(math.radians, (a, b, c, d))
    return math.degrees(math.atan2(math.sin(d - b) * math.cos(c), math.cos(a) * math.sin(c) - math.sin(a) * math.cos(c) * math.cos(d - b))) % 360


def nearest(book, khz):
    """The beacon on this channel that is most likely the one heard."""
    v = [(book.km(x[1], x[2]) or 0, name, x) for name, l in book.by.items() for x in l if abs(x[0] - khz) < 20]
    return min(v, default=None)


def main():
    freq, lat, lon = map(float, sys.argv[1:4])
    book = Directory(lat, lon)
    last, values, tones, clock, told = [], collections.deque(maxlen=20), np.zeros(0), 0.0, None
    part = np.zeros(0, "c8")
    rest = np.zeros(0, "c8")
    for x in read(RATE, 0.5):
        part = np.concatenate([part, x])
        clock += len(x) / RATE
        if len(part) < 2 * RATE:
            continue
        m = measure(part)
        whole = np.concatenate([rest, part])
        tones = np.concatenate([tones, tone(whole)])[-4500:]
        rest, part = whole[(len(whole) - 1440) // 480 * 480 + 480:], np.zeros(0, "c8")
        if not good(m):
            values.clear()
            continue
        values.append(m[0])
        last.append(m)
        # First after a few seconds, then again when the name is known, then every ten minutes.
        name = ident(tones) if len(values) >= 4 and int(clock) % 10 < 2 else None
        new = told is None and len(values) >= 4 or name and (told is None or told[1] != name[0]) or told and clock - told[0] > 600
        if not new:
            continue
        z = np.mean(np.exp(1j * np.radians(values)))
        radial, spread = math.degrees(np.angle(z)) % 360, math.degrees(math.sqrt(max(0.0, -2 * math.log(min(1.0, abs(z))))))
        code = name[0] if name else told[1] if told else None
        hit = None
        if code:
            e = book.find(code, freq / 1000)
            hit = (e[0], code, e[1]) if e else None
        hit = hit or (nearest(book, freq / 1000) if not code else None)
        told = (clock, code)
        data = {"mode": "VOR", "radial": round(radial, 1), "spread": round(spread, 1), "ident": code}
        text = f"radial {radial:.0f}°"
        if hit:
            km, short, (_, la, lo, country, title) = hit
            data.update(country=country, km=round(km) if km else None)
            if book.home[0] is not None:
                data["expected"] = round(bearing(la, lo, *book.home), 1)
                text += f", true direction {data['expected']:.0f}°, {km:.0f} km"
            # Without the Morse name it is only the most likely one.
            print(json.dumps({"category": "beacon", "source": short, "name": title, "lat": la, "lon": lo, "freq": freq, "valid": bool(code), "text": f"{short}: VOR {title} ({country}), this station is on {text}", "data": data}), flush=True)
        else:
            print(json.dumps({"category": "beacon", "source": code, "freq": freq, "valid": False, "text": f"VOR {code or ''}: this station is on {text}", "data": data}), flush=True)


if __name__ == "__main__":
    main()
