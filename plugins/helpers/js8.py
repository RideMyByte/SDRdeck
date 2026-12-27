#!/usr/bin/env python3
"""Runs js8 on one recording and prints readable messages. Usage: js8.py FILE DIAL_HZ. Needs python3-js8py.

A message is sent in pieces of 15 seconds, and this program is started anew for every piece. What is not
complete yet waits in a file next to the recording.
"""
import json
import os
import re
import subprocess
import sys
import time

# One piece may be lost to fading; after that nothing more is expected.
PATIENCE = 40
NEAR = 10


def is_call(s):
    return bool(s and re.fullmatch(r"[A-Z0-9/]{3,14}", s) and re.search(r"[A-Z]", s) and re.search(r"\d", s))


def message(t, complete):
    text = " ".join(t["text"].split())
    return {
        "category": "spot", "text": ("" if t["begun"] else "… ") + text + ("" if complete else " …"),
        # Every piece has a checksum, but a short one: a single piece without a call sign may be noise.
        "valid": bool(t["call"]) or t["pieces"] > 1, "source": t["call"], "name": t["call"], "freq": t["freq"], "snr": t["snr"],
        "data": {"mode": "JS8", "locator": t["grid"]},
    }


def collect(waiting, pieces, now):
    """Join the pieces heard now to what is waiting. Returns what still waits, and the finished messages.
    A piece: freq, snr, text, call, grid, first, last."""
    done = []
    for p in pieces:
        t = next((t for t in waiting if abs(t["freq"] - p["freq"]) <= NEAR), None)
        if t and t["time"] == now and t["end"] == p["text"]:
            continue  # the same piece, decoded twice
        if t and p["first"]:
            waiting.remove(t)
            done.append(message(t, False))
            t = None
        if not t:
            t = {"freq": p["freq"], "snr": p["snr"], "text": "", "call": None, "grid": None, "begun": p["first"], "pieces": 0}
            waiting.append(t)
        t.update(text=t["text"] + p["text"], call=t["call"] or p["call"], grid=t["grid"] or p["grid"], snr=max(t["snr"], p["snr"]), pieces=t["pieces"] + 1, time=now, end=p["text"])
        if p["last"]:
            waiting.remove(t)
            done.append(message(t, True))
    for t in [t for t in waiting if now - t["time"] > PATIENCE]:
        waiting.remove(t)
        done.append(message(t, False))
    return waiting, [m for m in done if m["text"].strip("… ")]


def pieces(out, dial):
    from js8py import Js8
    from js8py.frames import Js8FrameCompoundDirected

    found = []
    for line in out.splitlines():
        if re.match(r" ?<Decode|.*EOF on input", line) or not line.strip():
            continue
        try:
            f = Js8().parse_message(line.rstrip())
            text, flags = str(f), int(f.thread_type)
        except Exception:
            continue
        # The second half of a long call sign names the station that is called.
        call = None if isinstance(f, Js8FrameCompoundDirected) else getattr(f, "callsign", None) or getattr(f, "callsign_from", None)
        p = {"freq": dial + f.freq, "snr": f.db, "text": text, "call": call if is_call(call) else None, "grid": getattr(f, "grid", None) if call else None, "first": bool(flags & 1), "last": bool(flags & 2)}
        if text.strip() and not any(abs(x["freq"] - p["freq"]) <= NEAR and x["text"] == text for x in found):
            found.append(p)
    return found


def main():
    folder = sys.argv[1].rsplit("/", 1)[0]
    store = os.path.join(folder, "js8-waiting.json")
    out = subprocess.run(["js8", "--js8", "-b", "A", "-d", "2", sys.argv[1]], capture_output=True, text=True, timeout=28, cwd=folder).stdout
    try:
        with open(store) as f:
            waiting = json.load(f)
    except (OSError, ValueError):
        waiting = []
    waiting, done = collect(waiting, pieces(out, float(sys.argv[2])), time.time())
    with open(store, "w") as f:
        json.dump(waiting, f)
    for m in done:
        print(json.dumps(m))


if __name__ == "__main__":
    main()
