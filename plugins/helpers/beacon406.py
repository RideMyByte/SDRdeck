#!/usr/bin/env python3
"""Cospas-Sarsat 406 MHz distress beacons through dec406 (github.com/moricef/dec406, MIT).

Reads IQ samples (float32) from standard input, lets dec406_fgb_iq find and decode bursts of first-generation
beacons and writes one JSON event per decoded message. Self-tests are marked as such."""
import json
import re
import subprocess
import sys

FIELDS = {"Protocol": "protocol", "Country": "country", "Hex ID": "hex", "Identification": "ident", "Beacon type": "type"}
POSITION = re.compile(r"([\d.]+) ([NS]), ([\d.]+) ([EW])")


def event(block):
    """The event for the lines of one decoded message, or None."""
    d = {}
    for line in block:
        k, sep, v = line.partition(":")
        if sep and k.strip() in FIELDS:
            d[FIELDS[k.strip()]] = v.strip()
    if "hex" not in d:
        return None
    lat = lon = None
    for key in ("Composite position", "Position (PDF-1)", "Position"):
        m = next((POSITION.search(x) for x in block if x.startswith(key + ":") and POSITION.search(x)), None)
        if m:
            lat = float(m[1]) * (1 if m[2] == "N" else -1)
            lon = float(m[3]) * (1 if m[4] == "E" else -1)
            break
    test = any(re.match(r"(self-test|test protocol)\b.*:\s*(active|yes)", x.lower()) for x in block) or "test" in d.get("protocol", "").lower()
    d["test"] = test
    what = re.sub(r"^\d+ \((.*)\)$", r"\1", d.get("protocol", "beacon"))
    country = re.sub(r"^\d+ \((.*)\)$", r"\1", d.get("country", ""))
    text = f"{'Test: ' if test else 'DISTRESS: '}406 MHz {what}{', ' + country if country else ''}, {d['hex']}"
    return {"category": "other", "source": d["hex"], "name": d.get("ident"), "lat": lat, "lon": lon, "valid": True, "text": text, "data": d}


def main():
    rate = sys.argv[1]
    cmd = ["stdbuf", "-oL", "dec406_fgb_iq", "/dev/stdin", "-s", rate]
    with subprocess.Popen(cmd, stdin=sys.stdin.buffer, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as p:
        block = None
        for line in p.stdout:
            line = line.strip()
            if "BEACON DECODE" in line:
                block = []
            elif block is not None:
                if not line or line.startswith("["):
                    e = event(block)
                    if e:
                        print(json.dumps(e, ensure_ascii=False), flush=True)
                    block = None
                else:
                    block.append(line)


if __name__ == "__main__":
    main()
