#!/usr/bin/env python3
"""Telemetry of small satellites with gr-satellites. IQ data (16 bit) comes in, one JSON line per packet goes out.

usage: satellite.py CATALOGUE_NUMBER FREQUENCY RATE FOLDER. Everything received is also kept in FOLDER/telemetry.txt.
satellite.py --again SIGNAL FOLDER decodes the stored signal of a recording once more."""
import json, re, subprocess, sys, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def entry(number, freq):
    """What we know about the satellite; the same one may have several transmitters."""
    v = [s for s in json.loads((HERE.parent / "satellites.json").read_text()) if s["id"] == number and s["record"].startswith("satellite")]
    return min(v, key=lambda s: abs(s["freq"] - freq), default=None)


def description(s):
    """gr-satellites knows most satellites itself, newer ones are described here."""
    t = s["signal"]
    return (
        f"name: {json.dumps(s['name'])}\nnorad: {s['id']}\ndata:\n  &tlm Telemetry:\n    telemetry: ax25\n"
        f"transmitters:\n  downlink:\n    frequency: {s['freq']}\n    modulation: {t['modulation']}\n    baudrate: {t['baudrate']}\n"
        f"    framing: {t['framing']}\n    data:\n    - *tlm\n"
    )


def packets(lines):
    """Split the output at the headings. Messages of the program before the first one are no packets, and
    what does not even have an address is noise that passed for a packet."""
    block = None
    for l in lines:
        if l.startswith("-> Packet from"):
            if block:
                yield block
            block = []
        elif l.startswith("Could not parse"):
            block = None
        elif block is not None and (block or l.strip()):
            block.append(l.rstrip("\n"))
    if block:
        yield block


def readable(text):
    """The text in a byte string if it is one for people."""
    raw = text.encode("latin-1", "replace").decode("unicode_escape", "replace")
    plain = "".join(c if c.isprintable() else " " for c in raw)
    good = sum(c.isascii() and (c.isalnum() or c in " .,:;=-+/%()") for c in raw)
    return " ".join(plain.split()) if len(raw) >= 4 and good > 0.85 * len(raw) else None


def describe(block, name):
    text = "\n".join(block)
    # AX.25 puts the receiver first.
    calls = re.findall(r"callsign = u?'([^']*)'", text)
    source = calls[1].strip() if len(calls) > 1 else None
    info = re.search(r"info = b(['\"])(.*)\1 \(total \d+\)", text)
    words = readable(info[2]) if info else None
    if words is None:
        # Some named values of decoded telemetry; constants and nested parts say little.
        values = [(k, v) for k, v in re.findall(r"^\s+(\w+) = (-?\d+(?:\.\d+)?)$", text, re.M) if k not in ("ssid", "control", "pid")]
        words = ", ".join(f"{k} {float(v):g}" for k, v in values[:8])
    return {"source": source or name, "name": name, "valid": True, "text": f"{name}: {words or 'telemetry'}"[:400], "data": {"satellite": name}}


def main(number, freq, rate, folder, source=None):
    s = entry(int(number), float(freq)) or {"name": number}
    if source is None:
        (Path(folder) / "satellite.json").write_text(json.dumps([number, freq, rate]))
    with tempfile.TemporaryDirectory() as tmp, open(Path(folder) / "telemetry.txt", "w") as out:
        what = str(number)
        if "signal" in s:
            what = f"{tmp}/satellite.yml"
            Path(what).write_text(description(s))
        command = ["gr_satellites", what, "--rawint16", "/dev/stdin", "--iq", "--samp_rate", str(rate)]
        p = subprocess.Popen(command, stdin=source or sys.stdin.buffer, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace", bufsize=1, env={**__import__("os").environ, "PYTHONUNBUFFERED": "1"})
        n = 0
        for block in packets(p.stdout):
            n += 1
            out.write(f"-- {time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())} UTC, packet {n}\n" + "\n".join(block) + "\n\n")
            out.flush()
            print(json.dumps(describe(block, s["name"])), flush=True)
        return p.wait()


if __name__ == "__main__":
    if sys.argv[1] == "--again":
        with open(sys.argv[2], "rb") as f:
            sys.exit(main(*json.loads((Path(sys.argv[2]).parent / "satellite.json").read_text()), sys.argv[3], f))
    sys.exit(main(*sys.argv[1:5]))
