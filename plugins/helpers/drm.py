#!/usr/bin/env python3
"""DRM radio on long, medium and short wave, decoded by Dream 2.2 (the version with --status-socket).

Same frames on stdin and stdout as dab.py: type (1 byte), length (4 bytes, little endian), payload.
stdin 1: scale factor (float 32) and complex 16 bit samples at 48 kHz. stdout 1: audio (16 bit, 48 kHz,
stereo), 2: JSON about the station."""
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

import numpy as np

CODECS = ["AAC", "Opus", "", "xHE-AAC"]
BANDWIDTHS = ["4.5", "5", "9", "10", "18", "20"]
lock = threading.Lock()


def send(kind, payload):
    with lock:
        sys.stdout.buffer.write(struct.pack("<BI", kind, len(payload)) + payload)
        sys.stdout.buffer.flush()


def state(d):
    """The part of Dream's status that a listener cares about."""
    found = []
    for s in d.get("service_list") or []:
        try:
            found.append({"sid": int(str(s.get("id", "0")), 16), "name": str(s.get("label", "")).strip(), "kind": (s.get("program_type") or {}).get("name"), "text": str(s.get("text") or "").strip(), "codec": CODECS[s.get("audio_coding", 2) & 3], "audio": bool(s.get("is_audio", True))})
        except (TypeError, ValueError):
            continue
    st, sig = d.get("status", {}), d.get("signal", {})
    # 0 means good, -1 nothing yet, 1 damaged.
    locked = st.get("fac") == 0
    first = next((s for s in found if s["audio"]), None)
    mode = d.get("mode") or {}
    parts = [first["codec"]] if first else []
    if locked and isinstance(mode.get("bandwidth"), int) and mode["bandwidth"] < len(BANDWIDTHS):
        parts.append(f"{BANDWIDTHS[mode['bandwidth']]} kHz")
    if locked and sig.get("snr_db"):
        parts.append(f"{sig['snr_db']:.0f} dB")
    return {"ensemble": "DRM" if locked else None, "services": [{"sid": s["sid"], "name": s["name"] or "DRM", "kind": s["kind"]} for s in found], "playing": first["sid"] if first else None, "format": " · ".join(x for x in parts if x) or None, "text": (first or {}).get("text") or None}


def status(path, p):
    while p.poll() is None:
        try:
            with socket.socket(socket.AF_UNIX) as s:
                s.connect(path)
                last, when = None, 0
                for line in s.makefile(encoding="utf-8", errors="replace"):
                    if not line.strip():
                        continue
                    v = json.dumps(state(json.loads(line)), ensure_ascii=False).encode()
                    if v != last and time.time() - when > 1:
                        last, when = v, time.time()
                        send(2, v)
        except (OSError, ValueError):
            pass
        time.sleep(0.5)


class Loudness:
    """Some stations arrive 20 dB quieter than others. Raises them slowly, never lowers, never clips."""

    def __init__(self):
        self.power, self.gain = 0.0, 1.0

    def __call__(self, d):
        x = np.frombuffer(d[: len(d) // 2 * 2], "<i2").astype("f4") / 32768
        power = float(np.mean(x * x)) if len(x) else 0.0
        # Pauses say nothing about the station.
        if power > 1e-6:
            self.power = power if not self.power else self.power + (power - self.power) * 0.01
        want = min(10.0, max(1.0, 0.1 / self.power ** 0.5)) if self.power else 1.0
        peak = float(np.max(np.abs(x))) if len(x) else 0.0
        end = min(self.gain + (want - self.gain) * 0.05, 0.95 / max(peak, 1e-9))
        y = x * np.linspace(min(self.gain, 0.95 / max(peak, 1e-9)), end, len(x), dtype="f4")
        self.gain = end
        return (np.clip(y, -1, 1) * 32767).astype("<i2").tobytes()


def audio(p):
    level = Loudness()
    while d := p.stdout.read(7680):
        send(1, level(d))


def main():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "s")
        p = subprocess.Popen(["dream", "-c", "6", "--sigsrate", "48000", "--audsrate", "48000", "-I", "-", "-O", "-", "--status-socket", path], cwd=tmp, env={**os.environ, "HOME": tmp}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        threading.Thread(target=status, args=(path, p), daemon=True).start()
        threading.Thread(target=audio, args=(p,), daemon=True).start()
        f, power = sys.stdin.buffer, None
        try:
            while len(h := f.read(5)) == 5:
                kind, n = struct.unpack("<BI", h)
                d = f.read(n)
                if len(d) < n or kind != 1:
                    continue
                x = np.frombuffer(d, "<i2", offset=4).astype("f4") * struct.unpack("<f", d[:4])[0]
                q = float(np.dot(x, x)) / max(1, len(x))
                power = q if power is None else power + (q - power) * 0.05
                p.stdin.write((np.clip(x * 0.1 / max(power, 1e-20) ** 0.5, -1, 1) * 32767).astype("<i2").tobytes())
                p.stdin.flush()
        except BrokenPipeError:
            pass
        p.kill()
        p.wait()
    os._exit(0)


if __name__ == "__main__":
    main()
