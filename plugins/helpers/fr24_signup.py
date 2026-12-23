#!/usr/bin/env python3
"""Signs up at Flightradar24 by answering the questions of their feeder program.

fr24_signup.py HOST PORT < {"email": .., "lat": .., "lon": ..}   prints {"key": .., "radar": ..} or {"error": ..}
The position is rounded to about a kilometre: the exact one is only needed for MLAT, which is not used."""
import json, os, pty, re, select, shutil, signal, sys, tempfile, time


def answers(mail, lat, lon, host, port):
    return [
        (r"email address \(username@domain", mail), (r"press ENTER/RETURN to continue", ""), (r"MLAT calculations", "no"),
        (r"3\.A - Enter antenna", f"{lat:.2f}"), (r"3\.B - Enter antenna", f"{lon:.2f}"), (r"3\.C - Enter antenna", "200"),
        (r"Enter your choice \(yes/no\)", "yes"), (r"use autoconfig", "no"), (r"Enter your receiver type", None),
        (r"Enter your connection type", "1"), (r"IP address/hostname", host), (r"data port number", port),
        (r"RAW data feed on port", "no"), (r"Basestation data feed", "no"), (r"try again\? \(yes/no\)", "no"),
    ]


def reply(text, rules):
    """The answer to the last question in the text."""
    found = [(m.start(), a) for p, a in rules for m in re.finditer(p, text)]
    if not found:
        return None
    a = max(found, key=lambda f: f[0])[1]
    if a is None:
        m = re.search(r"(\d) - [^\n]*Beast", text)
        a = m.group(1) if m else "4"
    return a


def result(log):
    key, radar = re.search(r"sharing key \(([0-9a-f]+)\)", log), re.search(r"radar id is ([\w-]+)", log)
    if key:
        return {"key": key.group(1), "radar": radar.group(1).rstrip(".,") if radar else None}
    lines = [l.strip() for l in log.splitlines() if re.search(r"error|invalid|fail|incorrect|exist|sorry", l, re.I)]
    return {"error": lines[-1][:200] if lines else "no answer from Flightradar24"}


def main():
    host, port = sys.argv[1:3]
    q = json.load(sys.stdin)
    program = shutil.which("fr24feed")
    if not program:
        return {"error": "fr24feed is not installed"}
    rules = answers(q["email"], float(q["lat"]), float(q["lon"]), host, port)
    with tempfile.NamedTemporaryFile(suffix=".ini") as conf:
        pid, fd = pty.fork()
        if pid == 0:
            os.execv(program, ["fr24feed", "--signup", "--adsb", "--config-file=" + conf.name])
        text = log = ""
        end = quiet = time.time()
        while time.time() < end + 75 and time.time() < quiet + 20:
            if select.select([fd], [], [], 0.7)[0]:
                try:
                    x = os.read(fd, 4096).decode(errors="replace")
                except OSError:
                    break
                if not x:
                    break
                text, log, quiet = text + x, log + x, time.time()
                continue
            a = reply(text, rules)
            if a is not None:
                text = ""
                os.write(fd, (a + "\n").encode())
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        return result(re.sub(r"\x1b\[[0-9;]*m", "", log))


if __name__ == "__main__":
    print(json.dumps(main()))
