#!/usr/bin/env python3
"""FreeDV RADE, versions 1 and 2, with librade (https://github.com/freedv/rade_c).

Same frames on stdin and stdout as dab.py: type (1 byte), length (4 bytes, little endian), payload.
stdin 1: scale factor (float 32) and complex 16 bit samples at 8 kHz. stdout 1: audio (16 bit, 48 kHz,
stereo), 2: JSON about the signal. Argument: the dial frequency in Hz, which decides the sideband."""
import ctypes
import json
import os
import struct
import sys

import numpy as np

LIBRARY = os.environ.get("LIBRADE", "/usr/local/lib/librade.so.2")
QUIET, V2 = 0x8, 0x10
FRAME, FEATURES = 160, 36
RATE = 8000


def lower_sideband(freq):
    """Amateurs use the lower sideband below 10 MHz, except on 60 m."""
    return freq < 10e6 and not 5.2e6 < freq < 5.5e6


def load(path=LIBRARY):
    lib, p, i, f = ctypes.CDLL(path), ctypes.c_void_p, ctypes.c_int, ctypes.c_float
    for name, result, args in [
        ("rade_initialize", None, []), ("rade_open", p, [p, i]), ("rade_version", i, []), ("rade_nin", i, [p]), ("rade_nin_max", i, [p]), ("rade_n_features_in_out", i, [p]), ("rade_n_eoo_bits", i, [p]),
        ("rade_rx", i, [p, p, p, p, p]), ("rade_sync", i, [p]), ("rade_snrdB_3k_est", f, [p]), ("rade_freq_offset", f, [p]), ("rade_mistune", i, [p]),
        ("rade_speech_dec_open", p, []), ("rade_speech_dec_reset", None, [p]), ("rade_speech_dec_frame", None, [p, p, p]), ("rade_bwe_open", p, []), ("rade_bwe_process", i, [p, p, i, p]),
    ]:
        g = getattr(lib, name)
        g.restype, g.argtypes = result, args
    if lib.rade_version() != 2:
        raise OSError("librade has another interface")
    lib.rade_initialize()
    return lib


class Receiver:
    """One version of the waveform."""

    def __init__(self, lib, version):
        self.lib, self.version = lib, version
        self.model = ctypes.create_string_buffer(b"built-in")
        self.r = lib.rade_open(ctypes.cast(self.model, ctypes.c_void_p), QUIET | (V2 if version == 2 else 0))
        if not self.r:
            raise OSError("rade_open failed")
        self.features = np.zeros(max(FEATURES, lib.rade_n_features_in_out(self.r)), "f4")
        self.bits = np.zeros(max(1, lib.rade_n_eoo_bits(self.r)), "f4")
        self.waiting = np.zeros(0, "c8")

    def __call__(self, x):
        """Vocoder features decoded from the samples, and whether the transmission ended."""
        self.waiting = np.concatenate([self.waiting, x])
        out, ended, at = [], False, 0
        while len(self.waiting) - at >= (n := self.lib.rade_nin(self.r)):
            part, end = np.ascontiguousarray(self.waiting[at:at + n]), ctypes.c_int(0)
            at += n
            k = self.lib.rade_rx(self.r, self.features.ctypes.data, ctypes.addressof(end), self.bits.ctypes.data, part.ctypes.data)
            if k > 0:
                out.append(self.features[:k].copy())
            ended |= bool(end.value)
        self.waiting = self.waiting[at:]
        return (np.concatenate(out) if out else None), ended

    @property
    def sync(self):
        return bool(self.lib.rade_sync(self.r))


class Decoder:
    """Both versions listen until one finds its signal; then only that one goes on."""

    def __init__(self, lib, freq):
        self.lib, self.lower = lib, lower_sideband(freq)
        self.receivers, self.active = [Receiver(lib, 2), Receiver(lib, 1)], None
        self.voice, self.wide = lib.rade_speech_dec_open(), lib.rade_bwe_open()
        self.power = None

    def __call__(self, x):
        if self.lower:
            x = np.conj(x)
        q = float(np.mean(np.abs(x) ** 2)) if len(x) else 0.0
        self.power = q if self.power is None else self.power + (q - self.power) * 0.02
        x = (x / max(self.power, 1e-20) ** 0.5).astype("c8")
        sound = []
        for r in [self.active] if self.active else self.receivers:
            features, ended = r(x)
            if features is not None and (self.active in (None, r)):
                self.active = r
                sound.append(self.speech(features))
            if self.active is r and (ended or not r.sync):
                self.active = None
                self.lib.rade_speech_dec_reset(self.voice)
                # What the other one missed is over.
                for o in self.receivers:
                    o.waiting = o.waiting[:0]
        return b"".join(sound)

    def speech(self, features):
        out = []
        for f in features[: len(features) // FEATURES * FEATURES].reshape(-1, FEATURES):
            f, pcm, wide = np.ascontiguousarray(f), np.zeros(FRAME, "f4"), np.zeros(FRAME * 3, "<i2")
            self.lib.rade_speech_dec_frame(self.voice, f.ctypes.data, pcm.ctypes.data)
            pcm = (np.clip(pcm, -1, 1) * 32767).astype("<i2")
            if self.lib.rade_bwe_process(self.wide, pcm.ctypes.data, FRAME, wide.ctypes.data) != FRAME * 3:
                wide = np.repeat(pcm, 3)
            out.append(wide.repeat(2).tobytes())
        return b"".join(out)

    def state(self):
        a = self.active
        if a:
            return {"ensemble": "FreeDV", "services": [{"sid": 1, "name": f"FreeDV RADE V{a.version}", "kind": None}], "playing": 1, "format": f"RADE V{a.version} · {self.lib.rade_snrdB_3k_est(a.r):.0f} dB", "text": None}
        return {"ensemble": None, "services": [], "playing": None, "format": None, "text": None}


def send(kind, payload):
    sys.stdout.buffer.write(struct.pack("<BI", kind, len(payload)) + payload)
    sys.stdout.buffer.flush()


def main():
    d, f, last, count = Decoder(load(), float(sys.argv[1])), sys.stdin.buffer, None, 0
    while len(h := f.read(5)) == 5:
        kind, n = struct.unpack("<BI", h)
        b = f.read(n)
        if len(b) < n or kind != 1:
            continue
        x = np.frombuffer(b, "<i2", offset=4).astype("f4") * struct.unpack("<f", b[:4])[0]
        pcm = d(x[0::2] + 1j * x[1::2])
        for i in range(0, len(pcm), 7680):
            send(1, pcm[i:i + 7680])
        s, count = d.state(), count + len(x) // 2
        # Strength changes all the time; once a second is enough.
        if last is None or s["playing"] != last["playing"] or (s != last and count > RATE):
            last, count = s, 0
            send(2, json.dumps(s, ensure_ascii=False).encode())


if __name__ == "__main__":
    main()
