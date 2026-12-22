#!/usr/bin/env python3
"""DAB and DAB+ radio: plays one station of an ensemble and reports names and texts.

Arguments: the number of the station in hex, or nothing to play the first one.
stdin:  frames of type (1 byte), length (4 bytes, little endian) and payload. Type 1 is a scale factor
        (float 32) and complex 16 bit samples at 2.048 MHz, type 2 is the number of another station in hex.
stdout: frames of the same form. Type 1 is audio (16 bit, 48 kHz, stereo), type 2 is JSON.

Needs python3-csdr, python3-csdr-eti and dablin.
"""
import io
import json
import os
import pickle
import re
import struct
import subprocess
import sys
import threading
import time

import numpy as np
from csdreti.modules import EtiDecoder
from pycsdr.modules import Buffer, Shift
from pycsdr.types import Format

RATE = 2_048_000
lock = threading.Lock()


def send(kind, payload):
    with lock:
        sys.stdout.buffer.write(struct.pack("<BI", kind, len(payload)) + payload)
        sys.stdout.buffer.flush()


def crc16(data, poly=0x1021, start=0xFFFF):
    c = start
    for b in data:
        c ^= b << 8
        for _ in range(8):
            c = (c << 1 ^ poly if c & 0x8000 else c << 1) & 0xFFFF
    return c


# Upper half of the character set shared by DAB and RDS.
EBU = ("áàéèíìóòúùÑÇŞß¡Ĳ" "âäêëîïôöûüñçşǧıĳ" "ªα©‰Ǧěňőπ€£$←↑→↓" "º¹²³±İńűµ¿÷°¼½¾§"
       "ÁÀÉÈÍÌÓÒÚÙŘČŠŽÐĿ" "ÂÄÊËÎÏÔÖÛÜřčšžđŀ" "ÃÅÆŒŷÝÕØÞŊŔĆŚŹŦð" "ãåæœŵýõøþŋŕćśźŧ ")


def text_of(data, charset):
    if charset == 15:
        return data.decode("utf-8", "replace")
    if charset == 6:
        return data.decode("utf-16-be", "replace")
    return "".join(chr(b) if b < 128 else EBU[b - 128] for b in data)


class Texts:
    """Reads the running text (dynamic label) that DAB+ stations send inside the audio stream."""

    LENGTHS = (4, 6, 8, 12, 16, 24, 32, 48)

    def __init__(self, show):
        self.show = show
        self.reset()

    def reset(self):
        self.frames, self.last, self.group, self.parts, self.charset, self.toggle = [], (0, 0), b"", [], 0, None

    def frame(self, data):
        """One 24 ms piece of the sub-channel. Five of them form a superframe."""
        self.frames.append(data)
        if len(self.frames) < 5:
            return
        self.frames = self.frames[-5:]
        sf = b"".join(self.frames)
        if sf[:2] == b"\0\0" or crc16(sf[2:11], 0x782F, 0) != sf[0] << 8 | sf[1]:
            return
        self.frames = []
        count = {0: 4, 1: 2, 2: 6, 3: 3}[sf[2] >> 5 & 3]
        bits = int.from_bytes(sf[3:12], "big")
        starts = [{2: 5, 3: 6, 4: 8, 6: 11}[count]] + [bits >> (72 - 12 * (i + 1)) & 0xFFF for i in range(count - 1)] + [len(sf) * 110 // 120]
        for a, b in zip(starts, starts[1:]):
            au = sf[a:b]
            if len(au) > 4 and crc16(au[:-2]) ^ 0xFFFF == au[-2] << 8 | au[-1] and au[0] >> 5 == 4:
                at, n = 2, au[1]
                if n == 255:
                    at, n = 3, n + au[2]
                self.pad(au[at:at + n])

    def pad(self, p):
        if len(p) < 3 or p[-2] >> 6:
            return
        kind, listed, x = p[-2] >> 4 & 3, p[-1] & 2, p[:-2][::-1]
        if kind == 1:  # short: 4 bytes, the first is the indicator
            if listed:
                self.field(x[0] & 31, x[1:4])
                self.last = (x[0] & 31, 3)
            else:
                self.field(self.follow(self.last[0]), x[:4])
        elif kind == 2:
            if not listed:
                return self.field(self.follow(self.last[0]), x[:self.last[1]])
            fields, at = [], 0
            while at < min(4, len(x)):
                ci = x[at]
                at += 1
                if ci & 31 == 0:
                    break
                fields.append((ci & 31, self.LENGTHS[ci >> 5]))
            for t, n in fields:
                self.field(t, x[at:at + n])
                at += n
            if fields:
                # Without a new list the next field continues the last one with the size of all.
                self.last = (fields[-1][0], at)

    @staticmethod
    def follow(t):
        return 3 if t == 2 else t

    def field(self, t, data):
        if t == 2:
            self.group = data
        elif t == 3 and self.group:
            self.group += data
        else:
            return
        g = self.group
        if len(g) < 2:
            return
        command = g[0] & 16
        n = 2 + (0 if command else (g[0] & 15) + 1) + 2
        if len(g) < n:
            return
        self.group = b""
        if command or crc16(g[:n - 2]) ^ 0xFFFF != g[n - 2] << 8 | g[n - 1]:
            return
        first, final = g[0] & 64, g[0] & 32
        if first:
            self.parts, self.charset, self.toggle = [], g[1] >> 4, g[0] & 128
        elif self.toggle != g[0] & 128 or (g[1] >> 4 & 7) != len(self.parts):
            self.parts, self.toggle = [], None
            return
        self.parts.append(g[2:n - 2])
        if final:
            t = text_of(b"".join(self.parts), self.charset)
            self.show(re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f]", " ", t)).strip())


class Player:
    """Runs dablin for one station and collects what it finds out about the ensemble."""

    def __init__(self, service):
        self.state = {"ensemble": None, "id": None, "services": {}, "playing": None, "format": None, "text": None}
        self.sub, self.sent, self.dirty, self.service, self.p = {}, None, time.monotonic(), service, None
        self.playing_sub = None
        self.start(service)

    def start(self, service):
        self.service, self.old = service, self.p
        self.playing_sub = None
        self.state.update(playing=None, format=None, text=None)
        self.p = subprocess.Popen(["dablin", "-w"] + (["-s", hex(service)] if service else ["-1"]), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        threading.Thread(target=self.notes, args=(self.p,), daemon=True).start()
        threading.Thread(target=self.audio, args=(self.p,), daemon=True).start()
        if self.old:
            self.old.kill()

    def feed(self, eti):
        try:
            self.p.stdin.write(eti)
            self.p.stdin.flush()
        except OSError:
            pass

    def audio(self, p):
        f = p.stdout
        while True:
            h = f.read(44)
            if len(h) < 44:
                return
            channels, rate = struct.unpack("<HI", h[22:28])
            if h[:4] != b"RIFF" or channels not in (1, 2) or rate < 8000:
                return
            block = rate // 25 * channels * 2
            while p is self.p:
                d = f.read(block)
                if len(d) < block:
                    return
                x = np.frombuffer(d, "<i2").reshape(-1, channels)
                if channels == 1:
                    x = np.repeat(x, 2, axis=1)
                if rate != 48000:
                    at = np.arange(1920) * rate / 48000
                    x = np.stack([np.interp(at, np.arange(len(x)), x[:, i]) for i in (0, 1)], axis=1).astype("<i2")
                send(1, x.tobytes())

    def notes(self, p):
        for line in io.TextIOWrapper(p.stderr, "utf-8", "replace", newline=None):
            if p is not self.p:
                return
            line = re.sub(r"\x1b\[[0-9;]*m|\x1b\][^\x07]*\x07", "", line)
            s = self.state
            if m := re.search(r"EId 0x([0-9A-F]+): ensemble label '(.*?)' \('", line):
                s["id"], s["ensemble"] = m[1], m[2].strip()
            elif m := re.search(r"SId 0x([0-9A-F]+): programme service label '(.*?)' \('", line):
                s["services"].setdefault(m[1], {})["name"] = m[2].strip()
            elif m := re.search(r"SId 0x([0-9A-F]+): audio service \(SubChId +(\d+), (DAB\+?), primary", line):
                s["services"].setdefault(m[1], {})["system"] = m[3]
                self.sub[int(m[2])] = m[1]
            elif m := re.search(r"SId 0x([0-9A-F]+): programme type \(static\): '(.*?)'", line):
                s["services"].setdefault(m[1], {})["kind"] = m[2]
            elif m := re.search(r"playing sub-channel (\d+)", line):
                self.playing_sub = int(m[1])
            elif m := re.search(r"format: (.*)", line):
                s["format"] = m[1].strip()
            else:
                continue
            self.dirty = time.monotonic()

    def show(self, text):
        if text != self.state["text"]:
            self.state["text"] = text
            self.dirty = time.monotonic()

    def report(self):
        """Names arrive in quick succession; wait until they settle."""
        s = self.state
        s["playing"] = self.sub.get(self.playing_sub)
        if self.dirty is None or time.monotonic() - self.dirty < 0.3:
            return
        self.dirty = None
        v = dict(s, services=sorted(({"sid": int(k, 16), "name": v["name"], "kind": v.get("kind")} for k, v in s["services"].items() if v.get("system") and v.get("name")), key=lambda v: v["name"].lower()))
        v["playing"] = int(s["playing"], 16) if s["playing"] else None
        b = json.dumps(v).encode()
        if b != self.sent:
            self.sent = b
            send(2, b)


def eti_loop(reader, player, decoder):
    texts, buf, filtered = Texts(lambda t: player.show(t)), b"", None
    service = player.service
    while (d := reader.read()) is not None:
        buf += bytes(d)
        whole = len(buf) // 6144 * 6144
        if not whole:
            continue
        player.feed(buf[:whole])
        if service != player.service:
            service = player.service
            texts.reset()
        for at in range(0, whole, 6144):
            f = buf[at:at + 6144]
            streams, pos = f[5] & 127, 8 + 4 * (f[5] & 127) + 4 + (96 if f[5] & 128 else 0)
            for i in range(streams):
                h = int.from_bytes(f[8 + 4 * i:12 + 4 * i], "big")
                n = (h & 1023) * 8
                if h >> 26 == player.playing_sub:
                    texts.frame(f[pos:pos + n])
                pos += n
        buf = buf[whole:]
        player.report()
        # The others need no decoding as soon as it is clear what is played.
        playing = player.sub.get(player.playing_sub)
        if playing and playing != filtered:
            filtered = playing
            decoder.setServiceIdFilter([int(playing, 16)])


def meta_loop(reader, shifter):
    """Follow a frequency error of the receiver, at most one carrier (1 kHz)."""
    shift = 0.0
    while (d := reader.read()) is not None:
        s = io.BytesIO(bytes(d))
        while s.tell() < len(s.getbuffer()):
            try:
                v = pickle.load(s)
            except Exception:
                break
            coarse, fine = v.get("coarse_frequency_shift"), v.get("fine_frequency_shift")
            if coarse:
                shift -= 16 * (1 if coarse > 0 else -1)
            elif fine and abs(fine) > 10:
                shift -= fine / 3
            else:
                continue
            shift = max(-1000.0, min(1000.0, shift))
            shifter.setRate(shift / RATE)


def main():
    first = int(sys.argv[1], 16) if len(sys.argv) > 1 and sys.argv[1] else 0
    iq = Buffer(Format.COMPLEX_FLOAT, size=2 ** 21)
    shifter, shifted = Shift(0), Buffer(Format.COMPLEX_FLOAT, size=2 ** 21)
    shifter.setReader(iq.getReader())
    shifter.setWriter(shifted)
    decoder, eti, meta = EtiDecoder(), Buffer(Format.CHAR), Buffer(Format.CHAR)
    decoder.setMetaWriter(meta)
    player = Player(first)
    threading.Thread(target=eti_loop, args=(eti.getReader(), player, decoder), daemon=True).start()
    threading.Thread(target=meta_loop, args=(meta.getReader(), shifter), daemon=True).start()
    decoder.setWriter(eti)
    decoder.setReader(shifted.getReader())
    f, power = sys.stdin.buffer, None
    while len(h := f.read(5)) == 5:
        kind, n = struct.unpack("<BI", h)
        d = f.read(n)
        if len(d) < n:
            break
        if kind == 2:
            player.sub and decoder.setServiceIdFilter([int(d, 16)])
            player.start(int(d, 16))
            continue
        scale = struct.unpack("<f", d[:4])[0]
        x = np.frombuffer(d, "<i2", offset=4).astype("f4")
        x *= scale
        p = float(np.dot(x[::16], x[::16])) / max(1, len(x[::16]))
        power = p if power is None else power + (p - power) * 0.05
        x *= 0.2 / max(power, 1e-20) ** 0.5
        iq.write(x.tobytes())
    player.p.kill()
    os._exit(0)


# The decoder library prints to stdout, which carries the audio here.
out = os.dup(1)
os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
sys.stdout = io.TextIOWrapper(os.fdopen(out, "wb"))
if __name__ == "__main__":
    main()
