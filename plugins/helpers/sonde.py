#!/usr/bin/env python3
"""Weather balloons: finds out which kind of radiosonde is sending and starts the right decoder.

stdin:  complex float 32 at 96 kHz
stdout: one JSON object per line, as written by the decoders of rs1729 (dft_detect, rs41mod, ...)
"""
import os
import subprocess
import sys
import threading
import time
from collections import deque

RATE = 96000
BLOCK = RATE * 8 // 4  # a quarter of a second
LISTEN = 24  # blocks that are examined, 6 s
# Without a message for this long the kind is examined again.
PATIENCE = float(os.environ.get("SDRDECK_SONDE_PATIENCE", 45))
IQ = ["-", str(RATE), "32", "--IQ", "0", "--dc"]
KINDS = {
    "RS41": ["rs41mod", *IQ, "--ptu2", "--json"],
    "DFM": ["dfm09mod", *IQ, "--ptu", "--json"],
    "M10": ["m10mod", *IQ, "--ptu", "--json"],
    "M20": ["m20mod", *IQ, "--ptu", "--json"],
    "LMS6": ["lms6Xmod", *IQ, "--json"],
    "MK2LMS": ["lms6Xmod", *IQ, "--json"],
    "MTS01": ["mts01mod", *IQ, "--json"],
    "MRZ": ["mp3h1mod", *IQ, "--ptu", "--json"],
    "IMET4": ["imet4iq", "--iq", "0.0", "--lpIQ", "--dc", "--json", "-", str(RATE), "32"],
}


def kind(text):
    """The best hit in the output of dft_detect as name and whether the signal is upside down."""
    best = None
    for line in text.splitlines():
        name, colon, rest = line.partition(":")
        try:
            score = float(rest.split()[0].rstrip(","))
        except (IndexError, ValueError):
            continue
        name = next((k for k in KINDS if name.strip().upper().startswith(k)), None)
        if colon and name and (best is None or abs(score) > abs(best[1])):
            best = name, score
    return best and (best[0], best[1] < 0)


def command(name, inverted):
    c = list(KINDS[name])
    # The other kinds recognise the direction themselves.
    return c + ["-i"] if inverted and name in ("DFM", "MRZ") else c


def detect(data):
    r = subprocess.run(["dft_detect", *IQ[3:], *IQ[:3]], input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
    return kind(r.stdout.decode(errors="replace"))


class Decoder:
    def __init__(self, name, inverted):
        self.last = time.monotonic()
        self.p = subprocess.Popen(command(name, inverted), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.p.stdout:
            if line.startswith(b"{"):
                self.last = time.monotonic()
                sys.stdout.buffer.write(line)
                sys.stdout.buffer.flush()

    def feed(self, data):
        """False when the decoder ended or has been silent for too long."""
        try:
            self.p.stdin.write(data)
            self.p.stdin.flush()
        except OSError:
            return False
        return time.monotonic() - self.last < PATIENCE

    def stop(self, finish=False):
        try:
            self.p.stdin.close()
        except OSError:
            pass
        if not finish:
            self.p.kill()
        self.p.wait()
        time.sleep(0.1)


def main():
    recent, fresh, decoder = deque(maxlen=LISTEN), 0, None
    while True:
        data = sys.stdin.buffer.read(BLOCK)
        if len(data) < BLOCK:
            break
        if decoder:
            if not decoder.feed(data):
                decoder.stop()
                decoder, fresh = None, 0
                recent.clear()
            continue
        recent.append(data)
        fresh += 1
        if fresh < LISTEN:
            continue
        # Not more often than every three seconds.
        fresh = LISTEN // 2
        found = detect(b"".join(recent))
        if found:
            decoder = Decoder(*found)
            if not decoder.feed(b"".join(recent)):
                decoder.stop()
                decoder = None
            recent.clear()
    if decoder:
        decoder.stop(finish=True)


if __name__ == "__main__":
    main()
