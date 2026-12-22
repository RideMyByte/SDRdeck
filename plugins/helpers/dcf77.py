#!/usr/bin/env python3
"""Time signal of DCF77 (77.5 kHz). stdin: complex float 32 at 2 kHz centred on the carrier."""
import json
import os
import socket
import struct
import sys
import time
from datetime import datetime, timedelta, timezone

import numpy as np

RATE, STEP = 2000, 20  # samples per 10 ms
# chrony takes samples here when it is set up for it (see docs/hardware.md); without it the time is only shown.
CHRONY = os.environ.get("SDRDECK_CHRONY_SOCKET", "/run/chrony.dcf77.sock")


def tell_chrony(measured, offset):
    """One sample for chrony's SOCK reference clock: when it was measured and how far the clock is off."""
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        s.connect(CHRONY)
        sec = int(measured)
        s.send(struct.pack("@qqdiiii", sec, int((measured - sec) * 1e6), offset, 0, 0, 0, 0x534F434B))
        s.close()
        return True
    except OSError:
        return False


def bcd(bits):
    return sum(b * w for b, w in zip(bits, (1, 2, 4, 8, 10, 20, 40, 80)))


def telegram(b):
    """59 bits of one minute to the time they announce, or None."""
    if len(b) != 59 or b[0] or not b[20] or sum(b[21:29]) % 2 or sum(b[29:36]) % 2 or sum(b[36:59]) % 2 or b[17] == b[18]:
        return None
    try:
        t = datetime(2000 + bcd(b[50:58]), bcd(b[45:50]), bcd(b[36:42]), bcd(b[29:35]), bcd(b[21:28]))
    except ValueError:
        return None
    return (t, 2 if b[17] else 1) if t.isoweekday() == bcd(b[42:45]) else None


level, low, since, bits, last = None, False, 0, [], None
n = 0
buf = b""
while d := sys.stdin.buffer.read(STEP * 8 - len(buf)):
    buf += d
    if len(buf) < STEP * 8:
        continue
    a = float(np.abs(np.mean(np.frombuffer(buf, "<c8"))))
    buf = b""
    n += 1
    # The carrier is at full power most of the time; its amplitude drops to 15 % at each second.
    level = a if level is None else level + (a - level) * (0.02 if a > level * 0.7 else 0.0005)
    now = a < level * (0.65 if low else 0.5)
    if now and not low:
        gap = n - since
        if gap > 150:
            # The missing 59th second marks the start of a new minute.
            t = telegram(bits) if 170 < gap < 230 else None
            if t:
                utc = (t[0] - timedelta(hours=t[1])).replace(tzinfo=timezone.utc)
                measured = time.time()
                off = measured - utc.timestamp()
                # Only a minute that follows the one before is sure enough to set the clock by.
                sure = last is not None and t[0] - last == timedelta(minutes=1)
                told = sure and tell_chrony(measured, -off)
                print(json.dumps({"category": "time", "source": "DCF77", "name": "DCF77", "valid": last is None or t[0] - last == timedelta(minutes=1),
                                  "text": f"{t[0]:%Y-%m-%d %H:%M} {'CEST' if t[1] == 2 else 'CET'}", "data": {"utc": utc.isoformat(), "clock_error": round(off, 1), "set_clock": told}}), flush=True)
                last = t[0]
            bits = []
        since = n
    elif low and not now:
        w = n - since
        if 5 <= w <= 14:
            bits.append(0)
        elif 15 <= w <= 26:
            bits.append(1)
        if len(bits) > 60:
            bits = []
    low = now
