#!/usr/bin/env python3
"""Weather charts by fax: 120 lines a minute, black 425 Hz below and white 425 Hz above the middle of the channel.

stdin:  sound of upper sideband, dial 1.9 kHz below the channel, float 32 at 12 kHz
stdout: one JSON object for every chart; the picture goes to the folder given with --pictures
With --live NAME the chart so far is kept there as live-fax-NAME.jpg; between charts that file is empty.

Made for weak signals. The energies of both tones are compared instead of measuring the frequency, and a chart is
recognised by columns that repeat from line to line, so neither the start tone nor the beginning is needed."""
import json
import os
import sys
import time

import numpy as np

RATE, MIDDLE, SHIFT = 12000, 1900.0, 425.0
STEP = 4                      # samples per point
LINE = RATE // STEP // 2      # points per line
LOOK = 180                    # lines that decide whether there is a chart
SLANTS = np.arange(-120, 121, 15) * 1e-6
CHART, NOTHING = 2.0, 1.45    # chance gives about 1, steady interference up to 1.3 has been seen
SHORT, LONG = 300, 3000       # lines of a chart
CLEAR = 1.2                   # a slant has to be this much sharper than none


class Tones:
    """Energy of the two tones, one pair for every point."""

    def __init__(self):
        n = 16
        win = np.hanning(n + 2)[1:-1]
        k = np.arange(n)
        self.taps = [(win / win.sum() * np.exp(2j * np.pi * f * k / RATE))[::-1] for f in (MIDDLE - SHIFT, MIDDLE + SHIFT)]
        self.rest = np.zeros(n - 1, "f4")
        self.n = n

    def __call__(self, x):
        x = np.concatenate([self.rest, x])
        points = (len(x) - self.n + 1) // STEP
        if points <= 0:
            self.rest = x
            return np.zeros((0, 2), "f4")
        rows = np.lib.stride_tricks.sliding_window_view(x, self.n)[: points * STEP: STEP]
        out = np.stack([np.abs(rows @ t) ** 2 for t in self.taps], 1).astype("f4")
        self.rest = x[points * STEP:].copy()
        return out


def lines(points):
    n = len(points) // LINE
    return points[: n * LINE].reshape(n, LINE, 2)


def contrast(e):
    """-1 is black, 1 is white; without what a whole line has in common, because that is fading."""
    q = (e[..., 1] - e[..., 0]) / (e[..., 1] + e[..., 0] + 1e-30)
    return q - q.mean(1, keepdims=True)


def sheared(q, slant):
    """Lines moved against the clock error. Later lines begin later, or earlier."""
    w = q.shape[1]
    out = np.empty_like(q)
    for i, k in enumerate(np.rint(np.arange(len(q)) * w * slant).astype(int) % w):
        out[i, : w - k], out[i, w - k:] = q[i, k:], q[i, :k]
    return out


def sharpness(q, slant):
    return float(np.std(np.diff(sheared(q, slant).mean(0))))


def likeness(q):
    """How much columns repeat: 1 for chance. Neighbouring points are joined, lines on a chart are wider than one."""
    q = q[:, : LINE // 5 * 5].reshape(len(q), LINE // 5, 5).mean(2)
    best = (0.0, 0.0)
    for s in SLANTS:
        j = (np.arange(LINE // 5)[None] + np.rint(np.arange(len(q))[:, None] * (LINE // 5) * s).astype(int)) % (LINE // 5)
        c = np.take_along_axis(q, j, 1)
        best = max(best, (float(np.mean(c.sum(0) ** 2 / ((c**2).sum(0) + 1e-30))), float(s)))
    return best


def extent(q):
    """First and last line of a chart, with a small margin: outside of it the columns of the chart are missing."""
    n = 60
    parts = [likeness(q[i:i + n])[0] if i + n <= len(q) else 0.0 for i in range(0, len(q), n)]
    seen = [i for i, v in enumerate(parts) if v > NOTHING]
    if not seen:
        return 0, 0
    return max(0, (seen[0] - 1) * n), min(len(q), (seen[-1] + 2) * n)


def smooth(a, s, axis):
    r = int(3 * s + 0.5)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2)
    k = (k / k.sum()).astype("f4")
    pad = [(0, 0)] * a.ndim
    pad[axis] = (r, r)
    p = np.pad(a, pad, mode="edge")
    return sum(np.take(p, np.arange(i, i + a.shape[axis]), axis) * w for i, w in enumerate(k))


def picture(e):
    """Grey values of a chart from its energies."""
    e = smooth(smooth(e, 1.4, 0), 2.2, 1)
    q = contrast(e)
    q -= np.median(q, 1, keepdims=True)
    spread = np.convolve(np.pad(q.std(1), 4, mode="edge"), np.ones(9) / 9, "valid")
    q /= spread[:, None] + 1e-6
    # The best slant gives the sharpest columns. Looked for on a coarser picture first, that is much quicker.
    c = np.clip(q, -3, 1)
    n, m = len(c) // 4 * 4, LINE // 3
    small = c[:n, : m * 3].reshape(n // 4, 4, m, 3).mean((1, 3))
    sharp = {k: sharpness(small, k * 4e-6) for k in range(-150, 151, 5)}
    k, straight = max(sharp, key=sharp.get), max((-5, 0, 5), key=sharp.get)
    # Charts with few upright lines fit every slant about equally well. The clocks are good, so upright is the better guess.
    s = (k if sharp[k] > CLEAR * sharp[straight] else straight) * 1e-6
    s = max(s + np.arange(-6, 7, 2) * 1e-6, key=lambda s: sharpness(c[::2], s * 2))
    q = sheared(q, s)
    # Lines begin in the white margin.
    m = np.clip(q, -3, 1).mean(0)
    white = np.convolve(np.concatenate([m, m[:39]]), np.ones(40) / 40, "valid")
    q = np.roll(q, -int(np.argmax(white)) - 20, 1)
    lo, hi = np.percentile(q, [1.5, 70])
    return np.clip((q - lo) / (hi - lo + 1e-9) * 255, 0, 255).astype("u1"), float(s)


def preview(e):
    """A chart that is still arriving: half the size and not straightened, because it is made every few seconds."""
    n = len(e) // 2 * 2
    e = e[:n].reshape(n // 2, 2, LINE // 2, 2, 2).mean((1, 3))
    q = contrast(smooth(smooth(e, 0.7, 0), 1.1, 1))
    q -= np.median(q, 1, keepdims=True)
    q /= q.std(1, keepdims=True) + 1e-6
    m = np.clip(q, -3, 1).mean(0)
    q = np.roll(q, -int(np.argmax(np.convolve(np.concatenate([m, m[:19]]), np.ones(20) / 20, "valid"))) - 10, 1)
    lo, hi = np.percentile(q[::3], [1.5, 70])
    return np.clip((q - lo) / (hi - lo + 1e-9) * 255, 0, 255).astype("u1")


class Receiver:
    def __init__(self, done, show=None):
        """show gets the chart so far, and None when it is over."""
        self.tones, self.done, self.show, self.shown = Tones(), done, show, 0
        self.parts, self.points, self.checked, self.on = [], 0, 0, False
        self.first = 0       # line where the chart begins
        self.good = 0        # last line that looked like a chart

    def energies(self):
        e = np.concatenate(self.parts) if self.parts else np.zeros((0, 2), "f4")
        self.parts = [e]
        return lines(e)

    def cut(self, n):
        """Forget the first lines."""
        e = np.concatenate(self.parts)[n * LINE:]
        self.parts, self.points = [e.copy()], len(e)
        self.checked, self.first, self.good = self.checked - n, max(0, self.first - n), max(0, self.good - n)

    def feed(self, x):
        p = self.tones(x)
        self.parts.append(p)
        self.points += len(p)
        if self.points // LINE - self.checked >= 40:
            self.check()
        if self.show and self.on and self.points // LINE - self.shown >= 12:
            self.shown = self.points // LINE
            self.show(preview(self.energies()[self.first:]))

    def check(self):
        e = self.energies()
        n = self.checked = len(e)
        if n < LOOK:
            return
        like, _ = likeness(contrast(e[-LOOK:]))
        # Before every chart there are lines that are black except for the margin.
        lead = e[-40:].mean((0, 1))
        new = lead[0] > 1.6 * lead[1]
        if self.on:
            if like > NOTHING:
                self.good = n
            if n - self.first >= LONG or n - self.good >= 200 or new and n - self.first > 600:
                self.finish(n - 40 if new else self.good)
        elif like > CHART:
            self.on, self.good = True, n
            self.first = max(0, n - LOOK - 60)
        elif n > LOOK + 200:
            self.cut(n - LOOK - 100)

    def finish(self, last=None):
        e = self.energies()
        last = self.good if last is None else last
        if self.on:
            a, b = extent(contrast(e[self.first:last]))
            if b - a >= SHORT:
                self.done(*picture(e[self.first + a:self.first + b]))
        if self.on and self.show:
            self.show(None)
        self.on, self.shown = False, 0
        self.cut(max(0, min(last, len(e))))


def main():
    folder = sys.argv[sys.argv.index("--pictures") + 1]

    def done(grey, slant):
        from PIL import Image

        name = f"fax-{time.strftime('%Y%m%d-%H%M%S', time.gmtime())}.jpg"
        os.makedirs(folder, exist_ok=True)
        Image.fromarray(grey).save(os.path.join(folder, name), quality=82)
        print(json.dumps({"text": f"FAX {grey.shape[1]}x{grey.shape[0]}", "valid": True, "category": "picture", "source": None, "name": None, "data": {"image": name, "mode": "FAX"}}), flush=True)

    live = os.path.join(folder, f"live-fax-{sys.argv[sys.argv.index('--live') + 1]}.jpg") if "--live" in sys.argv else None

    def show(grey):
        """Replaced in one step, so nobody loads half a file."""
        with open(live + ".tmp", "wb") as f:
            if grey is not None:
                from PIL import Image

                Image.fromarray(grey).save(f, "JPEG", quality=75)
        os.replace(live + ".tmp", live)

    if live:
        os.makedirs(folder, exist_ok=True)
        show(None)
    r, rest = Receiver(done, show if live else None), b""
    while d := sys.stdin.buffer.read1(65536):
        rest += d
        n = len(rest) // 4 * 4
        r.feed(np.frombuffer(rest[:n], "<f4"))
        rest = rest[n:]
    r.finish()


if __name__ == "__main__":
    main()
