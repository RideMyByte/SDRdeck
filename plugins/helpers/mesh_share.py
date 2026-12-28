#!/usr/bin/env python3
"""Passes received MeshCore packets on to an analyzer such as CoreScope, as "observers" do.

    mesh_share.py KEYFILE          reads JSON lines: first the settings, then packets and {"listening": true/false}
    mesh_share.py KEYFILE --try    signs in with the settings and leaves again, without sending anything

It only sends to the server, takes nothing from there and has no way to transmit. The station has a key pair of its
own, made on the first start; the server checks the signature. Topics, messages and the signed login follow
github.com/Cisien/meshcoretomqtt."""
import base64
import json
import os
import queue
import re
import sys
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

VERSION = "SDRdeck"
VALID_S = 3600


def load_key(path):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat, PublicFormat
    public = lambda k: k.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    try:
        with open(path, "rb") as f:
            key = Ed25519PrivateKey.from_private_bytes(f.read())
    except FileNotFoundError:
        key = Ed25519PrivateKey.generate()
        # Reserved as first byte in MeshCore.
        while public(key)[0] in (0, 255):
            key = Ed25519PrivateKey.generate()
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
            f.write(key.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption()))
    return key, public(key).hex().upper()


def token(key, public, audience, now=None):
    """A login that is valid for an hour. The signature is written in hex, unlike in other tokens of this kind."""
    now = int(now or time.time())
    part = lambda v: base64.urlsafe_b64encode(json.dumps(v, separators=(",", ":")).encode()).rstrip(b"=")
    body = part({"alg": "Ed25519", "typ": "JWT"}) + b"." + part({"publicKey": public, "iat": now, "exp": now + VALID_S, "aud": audience})
    return (body + b"." + key.sign(body).hex().upper().encode()).decode()


def settings(c):
    u = urlsplit(c.get("url", ""))
    ports = {"wss": 443, "ws": 80, "mqtts": 8883, "mqtt": 1883}
    if u.scheme not in ports or not u.hostname:
        raise ValueError("the address looks like wss://mqtt.example.org/mqtt")
    if not re.fullmatch(r"[A-Z]{3}", c.get("region", "")):
        raise ValueError("the region is the three-letter code of an airport nearby")
    if u.scheme in ("ws", "mqtt") and c.get("password") and u.hostname not in ("localhost", "127.0.0.1"):
        print(json.dumps({"note": "the password goes to the server without encryption"}), flush=True)
    return {"host": u.hostname, "port": u.port or ports[u.scheme], "web": u.scheme.startswith("ws"), "tls": u.scheme in ("wss", "mqtts"), "path": u.path if len(u.path) > 1 else "/mqtt", "region": c["region"], "name": c.get("name") or "SDRdeck", "user": c.get("user") or "", "password": c.get("password") or "", "audience": c.get("audience") or u.hostname}


def stamp(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc)


def packet(c, public, d):
    """The message for one received packet. The strength is left out: this receiver does not know it in dBm."""
    t, raw = stamp(d["time"]), bytes.fromhex(d["raw"])
    m = {"origin": c["name"], "origin_id": public, "timestamp": t.isoformat(), "type": "PACKET", "direction": "rx", "time": t.strftime("%H:%M:%S"), "date": t.strftime("%d/%m/%Y"), "len": str(len(raw)), "packet_type": str(raw[0] >> 2 & 15), "route": "DF"[raw[0] & 3 < 2], "raw": d["raw"].upper()}
    if d.get("snr") is not None:
        m["SNR"] = str(round(d["snr"], 1))
    if d.get("ms"):
        m["duration"] = str(round(d["ms"]))
    if d.get("packet") and d.get("kind") != "trace":
        m["hash"] = d["packet"].upper()
    return m


def status(c, public, what):
    return {"status": what, "timestamp": datetime.now(timezone.utc).isoformat(), "origin": c["name"], "origin_id": public, "radio": "869.618,62.5,8,8", "model": "SDR receiver, listens only", "firmware_version": VERSION, "client_version": "sdrdeck"}


def say(**v):
    print(json.dumps(v), flush=True)


class Link:
    def __init__(self, c, key, public):
        self.c, self.key, self.public, self.sent = c, key, public, 0
        self.answer = threading.Event()
        self.good = False
        self.m = None

    def topic(self, what):
        return f"meshcore/{self.c['region']}/{self.public}/{what}"

    def sign(self):
        c = self.c
        if c["user"]:
            self.m.username_pw_set(c["user"], c["password"])
        else:
            self.m.username_pw_set(f"v1_{self.public}", token(self.key, self.public, c["audience"]))

    def start(self, quiet=False):
        import warnings
        import paho.mqtt.client as mqtt
        # The older interface is the one that both versions in use know.
        warnings.simplefilter("ignore", DeprecationWarning)
        more = {"callback_api_version": mqtt.CallbackAPIVersion.VERSION1} if hasattr(mqtt, "CallbackAPIVersion") else {}
        c = self.c
        self.m = m = mqtt.Client(client_id=f"sdrdeck-{self.public[:12]}{'-try' if quiet else ''}", transport="websockets" if c["web"] else "tcp", **more)
        if c["web"]:
            m.ws_set_options(path=c["path"])
        if c["tls"]:
            m.tls_set()
        if not quiet:
            m.will_set(self.topic("status"), json.dumps(status(c, self.public, "offline")))
        m.reconnect_delay_set(5, 300)

        def on_connect(m, _u, _f, code, *_):
            self.good = code == 0
            if self.good and not quiet:
                m.publish(self.topic("status"), json.dumps(status(c, self.public, "online")))
            say(state="connected" if self.good else "refused", error=None if self.good else mqtt.connack_string(code))
            self.answer.set()

        def on_disconnect(_m, _u, code, *_):
            was, self.good = self.good, False
            # After a refusal the server hangs up as well.
            if code and was:
                say(state="waiting", error=mqtt.error_string(code))
            # The next attempt needs a fresh signature.
            self.sign()

        m.on_connect, m.on_disconnect = on_connect, on_disconnect
        self.sign()
        m.connect_async(c["host"], c["port"], keepalive=45)
        m.loop_start()

    def send(self, d):
        if self.good and self.m.publish(self.topic("packets"), json.dumps(packet(self.c, self.public, d))).rc == 0:
            self.sent += 1
            return True

    def alive(self):
        if self.good:
            self.m.publish(self.topic("status"), json.dumps(status(self.c, self.public, "online")))

    def stop(self, quiet=False):
        if not self.m:
            return
        if self.good and not quiet:
            self.m.publish(self.topic("status"), json.dumps(status(self.c, self.public, "offline"))).wait_for_publish(3)
        self.m.on_disconnect = None
        self.m.disconnect()
        self.m.loop_stop()
        self.m, self.good = None, False


def main():
    try:
        key, public = load_key(sys.argv[1])
        c = settings(json.loads(sys.stdin.readline()))
    except (ValueError, OSError) as e:
        say(state="error", error=str(e))
        return 1
    say(state="ready", key=public)
    link = Link(c, key, public)
    if "--try" in sys.argv:
        link.start(quiet=True)
        if not link.answer.wait(20):
            say(state="silent", error="no answer from the server")
        link.stop(quiet=True)
        return 0
    lines = queue.Queue()

    def read():
        for line in sys.stdin:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()
    told = beat = time.monotonic()
    while True:
        try:
            line = lines.get(timeout=30)
            if line is None:
                break
            d = json.loads(line)
            # Online means that this receiver really listens to the network.
            if "listening" in d:
                if d["listening"] and not link.m:
                    link.start()
                elif not d["listening"] and link.m:
                    link.stop()
                    say(state="pausing", error=None)
            elif "raw" in d:
                link.send(d)
        except queue.Empty:
            pass
        except (ValueError, KeyError, IndexError):
            continue
        now = time.monotonic()
        if now - beat > 300:
            link.alive()
            beat = now
        if now - told > 10:
            say(sent=link.sent)
            told = now
    link.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
