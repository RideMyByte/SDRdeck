#!/usr/bin/env python3
"""Runs js8 on one recording and prints readable messages. Usage: js8.py FILE DIAL_HZ. Needs python3-js8py."""
import json
import re
import subprocess
import sys

from js8py import Js8

out = subprocess.run(["js8", "--js8", "-b", "A", "-d", "2", sys.argv[1]], capture_output=True, text=True, timeout=28, cwd=sys.argv[1].rsplit("/", 1)[0]).stdout
for line in out.splitlines():
    if re.match(r" ?<Decode|.*EOF on input", line) or not line.strip():
        continue
    try:
        f = Js8().parse_message(line.rstrip())
    except Exception:
        continue
    call, grid, text = getattr(f, "callsign", None), getattr(f, "grid", None), str(f).strip()
    if text:
        print(json.dumps({"category": "spot", "text": text, "valid": bool(call), "source": call, "name": call, "freq": float(sys.argv[2]) + f.freq, "snr": f.db, "data": {"mode": "JS8", "locator": grid or None}}))
