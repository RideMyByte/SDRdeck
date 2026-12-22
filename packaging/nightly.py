#!/usr/bin/env python3
"""Nightly care of a station: delete what is no longer needed, update the system, reboot if necessary.

Runs as root from sdrdeck-nightly.timer. Settings: /etc/sdrdeck/nightly.conf.
"nightly.py --dry-run" only says what would happen."""
import configparser, os, shutil, sqlite3, subprocess, sys, time
from pathlib import Path

CONF = "/etc/sdrdeck/nightly.conf"
DEFAULTS = {
    "data": "/var/lib/sdrdeck", "user": "sdrdeck", "recordings_days": "90", "raw_days": "2", "migration_days": "14", "journal_days": "14",
    "log_days": "60", "docker_days": "7", "update": "yes", "reboot": "yes", "wait_minutes": "180", "keep_origins": "", "low_space_gb": "5",
}
# Received signals before decoding; nobody looks at them once the recording is finished.
RAW = {".cadu", ".cf32", ".f32", ".cs16", ".s16", ".iq", ".raw", ".soft"}
RESULT = {".png", ".jpg", ".jpeg", ".ogg", ".wav"}
DAY = 86400
DRY = "--dry-run" in sys.argv


def say(text):
    print(("(dry run) " if DRY else "") + text, flush=True)


def size(path):
    files = [path] if path.is_file() else [f for f in path.rglob("*") if f.is_file() and not f.is_symlink()]
    return sum(f.stat().st_size for f in files)


def remove(path, why):
    say(f"delete {path} ({size(path) / 1e6:.1f} MB): {why}")
    if not DRY:
        shutil.rmtree(path) if path.is_dir() and not path.is_symlink() else path.unlink()


def database(data, write=False):
    c = sqlite3.connect(f"file:{data}/sdrdeck.db?mode={'rw' if write else 'ro'}", uri=True, timeout=30)
    return c


def recording(data, now=None):
    """Is a recording running? Entries left over from a crash end by themselves."""
    if not (data / "sdrdeck.db").exists():
        return False
    c = database(data)
    try:
        return c.execute("SELECT count(*) FROM recordings WHERE status='running' AND end>?", [(now or time.time()) * 1000]).fetchone()[0] > 0
    finally:
        c.close()


def soon(data, minutes=15):
    """Does a planned recording start soon? The hub keeps its time in this file."""
    try:
        start, end = (int(v) / 1000 for v in (data / "next-recording").read_text().split())
    except (OSError, ValueError):
        return False
    return start - minutes * 60 < time.time() < end


def recordings(data, days, raw_days, now=None):
    """Runs as the user of the hub, so that no file of the database ends up belonging to root."""
    now = now or time.time()
    base = data / "recordings"
    c = database(data, write=not DRY)
    known = set()
    kept = "keep" if any(r[1] == "keep" for r in c.execute("PRAGMA table_info(recordings)")) else "0"
    for id, name, end, status, keep in c.execute(f"SELECT id,name,end,status,{kept} FROM recordings").fetchall():
        known.add(str(id))
        folder = base / str(id)
        if status == "running":
            continue
        files = [f for f in folder.rglob("*") if f.is_file()] if folder.is_dir() else []
        useful = any((f.suffix.lower() in RESULT or f.name == "telemetry.txt") and f.stat().st_size > 0 for f in files)
        # Without a result yet, but the signal can still be decoded again.
        if not useful and end / 1000 > now - raw_days * DAY and any(f.suffix.lower() in {".cs16", ".cf32"} and f.stat().st_size for f in files):
            continue
        # The hub itself deletes recordings without a result after some days.
        if not keep and end / 1000 < now - days * DAY:
            if folder.is_dir():
                remove(folder, f"{name}, older than {days} days")
            if not DRY:
                with c:
                    c.execute("DELETE FROM recordings WHERE id=?", [id])
            continue
        for f in files:
            if f.suffix.lower() in RAW:
                remove(f, f"raw data of {name}, the result stays")
    c.close()
    for folder in base.iterdir() if base.is_dir() else []:
        if folder.name.isdigit() and folder.name not in known and folder.stat().st_mtime < now - DAY:
            remove(folder, "no longer in the list of recordings")


def old(folder, pattern, days, why):
    for f in sorted(Path(folder).glob(pattern)):
        if f.is_file() and not f.is_symlink() and f.stat().st_mtime < time.time() - days * DAY:
            remove(f, why)


def run(*command, env=None, quiet=False):
    """Returns whether it worked. In a dry run only what is marked as harmless is started by the caller."""
    r = subprocess.run(command, env={**os.environ, **(env or {})}, stdin=subprocess.DEVNULL, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if r.returncode or not quiet:
        print(r.stdout[-6000:].strip(), flush=True)
    if r.returncode:
        say(f"FAILED ({r.returncode}): {' '.join(command)}")
    return r.returncode == 0


def wait(data, minutes):
    """Never disturb a recording."""
    end = time.time() + minutes * 60
    while recording(data) or soon(data):
        if DRY:
            say("a recording is running or starts soon, would wait")
            return True
        if time.time() > end:
            return False
        time.sleep(20)
    return True


def update(origins):
    env = {"DEBIAN_FRONTEND": "noninteractive", "NEEDRESTART_MODE": "l", "LC_ALL": "C"}
    apt = ["apt-get", "-o", "DPkg::Lock::Timeout=600"]
    if origins:
        # Only for this run; "apt upgrade" by hand still sees everything.
        pref = Path("/run/sdrdeck-nightly.pref")
        pref.write_text("\n".join(f"Package: *\nPin: origin {o}\nPin-Priority: 50\n" for o in origins))
        apt += ["-o", f"Dir::Etc::preferences={pref}"]
    upgrade = ["upgrade", "--with-new-pkgs", "-y", "-o", "Dpkg::Options::=--force-confdef", "-o", "Dpkg::Options::=--force-confold"]
    if DRY:
        return run(*apt, "-s", *upgrade, env=env)
    return (
        run("dpkg", "--configure", "-a", env=env, quiet=True)
        and run(*apt, "update", env=env, quiet=True)
        and run(*apt, *upgrade, env=env)
        and run(*apt, "autoremove", "-y", env=env)
        and run(*apt, "clean", env=env, quiet=True)
    )


def outdated(report):
    """Is something old still in use? Returns the reason for a reboot and own services to start again."""
    if Path("/run/reboot-required").exists():
        return "the system asks for it", []
    lines = [l.split(": ", 1) for l in report.splitlines() if ": " in l]
    if any(k == "NEEDRESTART-KSTA" and v.strip() in ("2", "3") for k, v in lines):
        return "new kernel", []
    services = [v.strip() for k, v in lines if k == "NEEDRESTART-SVC"]
    others = [v for v in services if not v.startswith("sdrdeck-")]
    return ("services use old files: " + ", ".join(others) if others else None), services


def main():
    conf = configparser.ConfigParser()
    conf.read_dict({"nightly": DEFAULTS})
    conf.read(CONF)
    s = conf["nightly"]
    data = Path(s["data"])
    if "--recordings" in sys.argv:
        return recordings(data, s.getint("recordings_days"), s.getint("raw_days"))
    ok = True
    if not wait(data, s.getint("wait_minutes")):
        sys.exit("a recording did not end, nothing done")
    before = shutil.disk_usage("/").free
    if (data / "sdrdeck.db").exists():
        ok &= run("runuser", "-u", s["user"], "--", sys.executable, os.path.abspath(__file__), "--recordings", *(["--dry-run"] if DRY else []))
        old(data, "before-*.db*", s.getint("migration_days"), "copy from an earlier version")
    old("/var/log", "**/*.gz", s.getint("log_days"), "old log")
    old("/var/log", "**/*.[0-9]", s.getint("log_days"), "old log")
    if not DRY:
        ok &= run("journalctl", f"--vacuum-time={s.getint('journal_days')}d", quiet=True)
        if shutil.which("docker") and s.getint("docker_days") and subprocess.run(["systemctl", "-q", "is-active", "docker"]).returncode == 0:
            # Only intermediate steps of builds; images, containers and volumes stay.
            ok &= run("docker", "builder", "prune", "-f", "--filter", f"until={s.getint('docker_days') * 24}h", quiet=True)
    if s.getboolean("update"):
        ok &= update(s["keep_origins"].split())
    free = shutil.disk_usage("/").free
    say(f"free space: {free / 1e9:.1f} GB, {(free - before) / 1e6:+.0f} MB")
    if free < s.getfloat("low_space_gb") * 1e9:
        say("WARNING: little space left")
    report = ""
    if shutil.which("needrestart"):
        report = subprocess.run(["needrestart", "-b"], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL).stdout
    why, own = outdated(report)
    if why and not s.getboolean("reboot"):
        say(f"a reboot would be useful: {why}")
    elif (why or own) and ok:
        if not wait(data, s.getint("wait_minutes")):
            say("postponed to the next night, a recording is running")
        elif why:
            say(f"reboot: {why}")
            if not DRY:
                subprocess.run(["systemctl", "reboot"], check=True)
        else:
            say("start again: " + ", ".join(own))
            if not DRY:
                ok &= run("systemctl", "restart", *own, quiet=True)
    if not ok:
        sys.exit("finished with errors, see above")
    say("finished")


if __name__ == "__main__":
    main()
