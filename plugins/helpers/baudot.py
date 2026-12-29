"""Radio teletype, usually with 50 Bd: from complex samples to text.

Each of the two tones gets a filter exactly as long as one bit, and the stronger tone wins. That needs much
less signal than measuring the frequency, and nothing has to lock before the first letter.
"""
import numpy as np

RATE, STEP = 12000, 10
FS = RATE // STEP
HISTORY, BLOCK = 6 * FS, FS
LETTERS = "\0E\nA SIU\rDRJNFCKTZLWHYPQOBG\1MXV\2"
FIGURES = "\x003\n- '87\r$4\a,!:(5+)2#6019?&\1./=\2"


class Reader:
    """Start and stop bits to letters. Digits stay digits after a space, as the weather service sends them."""

    def __init__(self, sign, bit=FS / 50, amateur=False):
        self.sign, self.bit, self.amateur, self.s, self.figures = sign, bit, amateur, np.zeros(0), False
        # Characters, and those with a stop bit in its place.
        self.seen = self.good = 0

    def feed(self, soft):
        s = self.s = np.concatenate((self.s, self.sign * soft))
        bit = self.bit
        out, i, end = [], 1, len(s) - int(7 * bit)
        while i < end:
            if not (s[i - 1] > 0 >= s[i] and s[i + int(bit / 2)] < 0):
                i += 1
                continue
            v = sum(int(s[i + int(bit * (b + 1.5))] > 0) << b for b in range(5))
            self.seen += 1
            self.good += s[i + int(bit * 6.5)] > 0
            if v in (27, 31):
                self.figures = v == 27
            else:
                c = (FIGURES if self.figures else LETTERS)[v]
                if c not in "\0\r\a":
                    out.append(c)
                # Amateurs send the shift again before every group of digits.
                if self.amateur and c == " ":
                    self.figures = False
            i += int(bit * 6.4)
        self.s = s[max(0, min(i, len(s)) - 1):]
        return "".join(out)


class Baudot:
    """`feed` takes samples centred on the signal and returns the text for both meanings of the tones."""

    def __init__(self, shift, speed=50, amateur=False):
        self.bit = round(FS / speed)
        self.shift, self.offset, self.power = shift, 0.0, None
        self.rest, self.z = np.zeros(0, np.complex64), np.zeros(0, np.complex64)
        self.readers = Reader(1, FS / speed, amateur), Reader(-1, FS / speed, amateur)

    def feed(self, x):
        out = ["", ""]
        self.rest = np.concatenate((self.rest, x))
        while len(self.rest) >= BLOCK * STEP:
            new, self.rest = self.rest[:BLOCK * STEP].reshape(-1, STEP).mean(1), self.rest[BLOCK * STEP:]
            self.z = np.concatenate((self.z, new))[-(HISTORY + self.bit):]
            soft = self.soft()[-BLOCK:]
            for n, r in enumerate(self.readers):
                out[n] += r.feed(soft)
        return out

    def soft(self):
        """Positive while the upper tone is on."""
        z = self.z
        self.tune(z[-BLOCK:])
        t = np.arange(len(z)) * 2j * np.pi / FS
        tones = []
        for f in (self.offset + self.shift / 2, self.offset - self.shift / 2):
            c = np.concatenate((np.zeros(1), np.cumsum(z * np.exp(-t * f))))
            tones.append(np.concatenate((np.zeros(self.bit - 1), np.abs(c[self.bit:] - c[:-self.bit]))))
        # The tones fade independently. One that has been silent for long must not be blown up.
        level = [np.percentile(a, 85) for a in tones]
        least = 0.4 * max(level) + 1e-12
        return tones[0] / max(level[0], least) - tones[1] / max(level[1], least)

    def tune(self, z):
        """Short wave and the crystal of the receiver put the tones a little beside their place."""
        p = np.abs(np.fft.fft(z * np.hanning(len(z)))) ** 2
        self.power = p if self.power is None else 0.8 * self.power + 0.2 * p

        def at(o):
            tone = [np.sum(self.power[np.round(np.arange(o + d - 20, o + d + 21, 1.0) * len(z) / FS).astype(int) % len(z)]) for d in (self.shift / 2, -self.shift / 2)]
            return np.sqrt(tone[0] * tone[1])

        best = max(np.arange(-30, 31, 5.0), key=at)
        if at(best) > 1.15 * at(self.offset):
            self.offset = float(best)
