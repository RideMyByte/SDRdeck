#!/usr/bin/env python3
"""European ripple control on long wave (129.1, 135.6 and 139.0 kHz). stdin: complex float 32 at 12 kHz.

FSK with 200 Bd and 170 Hz shift, telegrams in the format IEC 60870-5 FT1.2 with a checksum:
68 L L 68 C A CI data CS 16. Framing and time telegram as in the FSK decoder of KiwiSDR.
"""
import json
import sys

import numpy as np
from scipy import signal

FS, BAUD = 12000, 200
DEC = FS // 2400
SPB = FS / DEC / BAUD


def event(text, category):
    print(json.dumps({"category": category, "text": text, "valid": True, "data": {"mode": "EFR"}}), flush=True)


class Uart:
    """Asynchronous receiver, 8 bits, even parity, SPB samples per bit."""

    def __init__(self, sink):
        self.sink = sink
        self.state = 'idle'
        self.cnt = 0.0
        self.bits = []
        self.last = 1
        self.perr = 0

    def feed(self, s):
        for v in s:
            v = int(v)
            if self.state == 'idle':
                if self.last == 1 and v == 0:
                    self.state = 'start'
                    self.cnt = SPB * 0.5
                self.last = v
                continue
            self.last = v
            self.cnt -= 1
            if self.cnt > 0:
                continue
            if self.state == 'start':
                if v != 0:
                    self.state = 'idle'
                    continue
                self.state = 'data'
                self.bits = []
                self.cnt += SPB
                continue
            self.bits.append(v)
            self.cnt += SPB
            if len(self.bits) == 10:          # 8 data, parity, stop
                self.state = 'idle'
                if self.bits[9] != 1:
                    self.sink(None)           # framing error
                    continue
                b = sum(bit << i for i, bit in enumerate(self.bits[:8]))
                if (sum(self.bits[:8]) + self.bits[8]) % 2:
                    self.perr += 1
                self.sink(b)


class Telegrams:
    def __init__(self, name):
        self.name = name
        self.buf = []
        self.count = 0
        self.bytes = 0

    def byte(self, b):
        if b is None:
            self.buf = []
            return
        self.bytes += 1
        self.buf.append(b)
        c = self.buf
        if len(c) <= 4:
            if len(c) == 4 and not (c[0] == 0x68 and c[1] == c[2] and c[3] == 0x68):
                self.buf = c[1:]
            elif c[0] != 0x68:
                self.buf = []
            return
        ln = c[1]
        if len(c) == ln + 6:
            self.buf = []
            if c[-1] != 0x16 or (sum(c[4:4 + ln]) & 0xFF) != c[-2]:
                return
            self.count += 1
            self.show(c, ln)

    def show(self, c, ln):
        user = c[4:4 + ln]
        if ln == 0x0A and (user[0] & 0x0F) == 7 and user[1] == 0 and user[2] == 0 and (c[13] & 0x7F) != 0x7F:
            # The time comes every few seconds; once in ten minutes is enough.
            if (c[9] & 0x3F) % 10 == 0 and c[8] >> 2 < 12:
                event(f"Time 20{c[13] & 0x7F:02d}-{c[12] & 0x0F:02d}-{c[11] & 0x1F:02d} {c[10] & 0x1F:02d}:{c[9] & 0x3F:02d} {'CEST' if c[10] & 0x80 else 'CET'}", "time")
            return
        kind = "Switching command" if ln == 0x13 and (user[0] & 0x0F) == 0 and user[1] == 0x20 else "Telegram"
        event(f"{kind} to {user[1]}: {' '.join('%02X' % v for v in user[3:])}", "")


class Decoder:
    def __init__(self):
        self.lp = signal.firwin(101, 350, fs=FS)
        self.zlp = np.zeros(len(self.lp) - 1, complex)
        n = max(3, int(SPB / 2))
        self.ma = np.ones(n) / n
        self.zma = np.zeros(n - 1)
        self.prev = 0j
        self.center = None
        self.tg = [Telegrams('normal'), Telegrams('invertiert')]
        self.uart = [Uart(self.tg[0].byte), Uart(self.tg[1].byte)]
        self.blocks = 0
        self.tones = None
        self.locked = None

    def block(self, x):
        # The idle tone is the strongest narrow line, the other tone is 170 Hz above it.
        X = np.abs(np.fft.fftshift(np.fft.fft(x * np.hanning(len(x))))) ** 2
        f = np.fft.fftshift(np.fft.fftfreq(len(x), 1 / FS))
        m = np.abs(f) < 1500
        w = max(3, int(20 * len(x) / FS))
        Xs = np.convolve(np.where(m, X, 0), np.ones(w) / w, 'same')
        i1 = np.argmax(Xs)
        snr = 10 * np.log10(Xs[i1] / (np.median(Xs[m]) + 1e-30))
        if snr > 15:
            c = f[i1] + 85
            if self.center is None or abs(c - self.center) > 40:
                self.center = c
            else:
                self.center = 0.9 * self.center + 0.1 * c
            self.tones = True
        else:
            self.tones = None
        if self.center is None:
            self.center = 0.0
        t = (np.arange(len(x)) + self.blocks * len(x)) / FS
        y = x * np.exp(-2j * np.pi * self.center * t)
        y, self.zlp = signal.lfilter(self.lp, 1, y, zi=self.zlp)
        y = y[::DEC]
        z = np.concatenate([[self.prev], y])
        self.prev = y[-1]
        fm = np.angle(z[1:] * np.conj(z[:-1]))
        fm, self.zma = signal.lfilter(self.ma, 1, fm, zi=self.zma)
        thr = 0.0
        bits = (fm > thr).astype(np.uint8)
        self.uart[0].feed(bits)
        self.uart[1].feed(1 - bits)
        self.blocks += 1


if __name__ == "__main__":
    dec, buf = Decoder(), b""
    while d := sys.stdin.buffer.read(FS * 8 - len(buf)):
        buf += d
        if len(buf) == FS * 8:
            dec.block(np.frombuffer(buf, np.complex64).astype(complex))
            buf = b""
