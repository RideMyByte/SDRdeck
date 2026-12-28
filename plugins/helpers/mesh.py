#!/usr/bin/env python3
"""LoRa networks: Meshtastic, MeshCore, MeshCom, LoRa APRS, FANET and Reticulum over RNode.

Reads IQ samples (float32) from standard input, lets lorarx demodulate them and writes one JSON event per line.
Only public channels are read: those with the well-known keys of the networks and those whose key the
administrator entered (SDRDECK_MESH_KEYS names a file with lines "name=key").
Messages to single persons stay closed.

Formats: meshtastic/protobufs and meshtastic/firmware, meshcore-dev/MeshCore docs/packet_format.md and payloads.md,
DK5EN/MeshCom-Firmware docs/architecture/11-wire-format.md, FANET protocol description of 3s1d,
markqvist/Reticulum RNS/Packet.py and RNS/Identity.py, markqvist/RNode_Firmware (one header byte per frame)."""
import base64
import hashlib
import hmac
import json
import math
import os
import re
import struct
import subprocess
import sys
import time

# bandwidth number of lorarx, spreading factors, sync words that are accepted
RADIO = {
    # LongFast, MediumFast and ShortSlow, which some regions agreed on; all share the one slot at 869.525 MHz.
    "meshtastic": (8, (11, 9, 8), {0x2B}),
    "meshcore": (6, (8,), {0x12}),
    "meshcom": (8, (11,), {0x2B}),
    "lora-aprs": (7, (12,), None),
    "fanet": (8, (7,), {0xF1}),
    # Common in Europe: 125 kHz, SF 8. RNode sets the sync word 0x12 (0x1424 on newer chips, which is the same).
    "reticulum": (7, (8,), {0x12}),
}


def keys():
    """Channels entered by the administrator."""
    out = []
    try:
        with open(os.environ.get("SDRDECK_MESH_KEYS", ""), encoding="utf-8") as f:
            lines = f.read().splitlines()
    except OSError:
        return out
    for line in lines:
        name, _, key = line.partition("=")
        if name.strip():
            out.append((name.strip(), key.strip()))
    return out


def key_bytes(s):
    s = s.strip()
    if re.fullmatch(r"(?:[0-9a-fA-F]{2}){16}|(?:[0-9a-fA-F]{2}){32}", s):
        return bytes.fromhex(s)
    try:
        return base64.b64decode(s + "=" * (-len(s) % 4))
    except ValueError:
        return b""


def printable(b):
    """Text as sent by people: UTF-8 without control characters."""
    s = b.decode("utf-8")
    return "".join(c for c in s if c == "\n" or c.isprintable()).strip()


# ---- Meshtastic

DEFAULT = bytes.fromhex("d4f1bb3a20290759f0bcffabcf4e6901")
PRESETS = ["LongFast", "MediumFast", "ShortFast", "MediumSlow", "LongModerate", "LongSlow", "ShortSlow", "ShortTurbo", "LongTurbo"]
ROLES = ["Client", "Client mute", "Router", "Router client", "Repeater", "Tracker", "Sensor", "TAK", "Client hidden", "Lost and found", "TAK tracker", "Router late", "Client base"]


def fields(b):
    """The fields of a protocol buffer as a list of (number, value). Raises ValueError if it is none."""
    out, i = [], 0

    def varint(i):
        v = 0
        for s in range(0, 70, 7):
            if i >= len(b):
                raise ValueError("cut off")
            v |= (b[i] & 127) << s
            i += 1
            if not b[i - 1] & 128:
                return v, i
        raise ValueError("too long")

    while i < len(b):
        tag, i = varint(i)
        n, kind = tag >> 3, tag & 7
        if n == 0:
            raise ValueError("field 0")
        if kind == 0:
            v, i = varint(i)
        elif kind in (1, 5, 2):
            size = {1: 8, 5: 4}.get(kind)
            if size is None:
                size, i = varint(i)
            if i + size > len(b):
                raise ValueError("cut off")
            v, i = b[i:i + size], i + size
        else:
            raise ValueError("unknown kind")
        out.append((n, v))
    return out


def number(v, form):
    if not isinstance(v, bytes) or len(v) != struct.calcsize(form):
        raise ValueError("wrong kind")
    return struct.unpack(form, v)[0]


def meshtastic_key(k):
    """Short keys stand for the public key with a changed last byte."""
    if len(k) == 1:
        return DEFAULT[:-1] + bytes([(DEFAULT[-1] + k[0] - 1) & 255]) if k[0] else b""
    return k


def xor(b):
    v = 0
    for x in b:
        v ^= x
    return v


def meshtastic_channels():
    v = [(n, DEFAULT, False) for n in PRESETS]
    for name, key in keys():
        k = meshtastic_key(key_bytes(key)) if key else DEFAULT
        if len(k) in (0, 16, 32):
            v.append((name, k, bool(key)))
    return [(n, k, xor(n.encode()) ^ xor(k), own) for n, k, own in v]


def meshtastic(p):
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    if len(p) < 17:
        return None
    to, src, ident, flags, channel = struct.unpack("<IIIBB", p[:14])
    e = {"net": "meshtastic", "id": f"!{src:08x}", "packet": f"{src:08x}{ident:08x}", "hops": max(0, (flags >> 5) - (flags & 7)) if flags >> 5 else None, "via_internet": bool(flags & 16) or None}
    if to != 0xFFFFFFFF:
        e["to"] = f"!{to:08x}"
    body = p[16:]
    for name, key, mark, own in meshtastic_channels():
        if mark != channel:
            continue
        nonce = struct.pack("<QII", ident, src, 0)
        plain = body
        if key:
            d = Cipher(algorithms.AES(key), modes.CTR(nonce)).decryptor()
            plain = d.update(body) + d.finalize()
        try:
            f = dict(fields(plain))
            port, data = f.get(1), f.get(2, b"")
            if not isinstance(port, int) or not 0 < port < 512 or not isinstance(data, bytes):
                continue
            return meshtastic_data(dict(e, channel=name, **({"own": True} if own else {})), port, data, f)
        except (ValueError, UnicodeDecodeError):
            continue
    return closed(e)


def closed(e):
    """Encrypted or for one person: who writes to whom is nobody's business either."""
    return {k: v for k, v in e.items() if k not in ("to", "channel", "path")} | {"kind": "closed"}


def pairs(way):
    """Neighbours on a way; nodes that did not tell who they are leave a gap."""
    return [[a, b] for a, b in zip(way, way[1:]) if a != b and "!ffffffff" not in (a, b)]


def meshtastic_data(e, port, data, outer):
    if port == 1:
        if "to" in e:
            return closed(e)
        text = printable(data)
        if outer.get(8) and len(text) < 12:
            return dict(e, kind="reaction", say=text)
        return dict(e, kind="chat", message=text)
    f = fields(data)
    d = dict(f)
    if port == 3:
        if 1 not in d or 2 not in d:
            return dict(e, kind="heard")
        e.update(kind="position", lat=number(d[1], "<i") * 1e-7, lon=number(d[2], "<i") * 1e-7)
        if isinstance(d.get(3), int) and d[3] < 20000:
            e["alt"] = d[3]
        if d.get(15):
            e["speed"] = d[15] * 3.6
        if d.get(16) and d.get(15):
            e["course"] = d[16] / 1e5 if d[16] > 360 else d[16]
        if d.get(23, 32) < 32 and d.get(23):
            # The place was made coarser on purpose: half the side of the square, in metres.
            e["accuracy"] = round(23905787.9 / 2 ** d[23])
        return e
    if port == 4:
        e.update(kind="node", name=printable(d.get(2, b"")), short=printable(d.get(3, b"")))
        role = d.get(7, 0)
        e["role"] = ROLES[role] if isinstance(role, int) and role < len(ROLES) else None
        return e
    if port == 67:
        out = {}
        for n, names in ((2, {1: ("battery", 0), 2: ("voltage", 1), 3: ("channel_use", 1), 4: ("air_time", 1), 5: ("uptime", 0)}), (3, {1: ("temperature", 1), 2: ("humidity", 1), 3: ("pressure", 1), 13: ("wind_direction", 0), 14: ("wind_speed", 1)})):
            if isinstance(d.get(n), bytes):
                for k, v in fields(d[n]):
                    if k in names:
                        out[names[k][0]] = round(number(v, "<f"), 2) if names[k][1] else v
        return dict(e, kind="telemetry", values=out) if out else dict(e, kind="heard")
    if port == 8 and 2 in d and 3 in d:
        return dict(e, kind="waypoint", lat=number(d[2], "<i") * 1e-7, lon=number(d[3], "<i") * 1e-7, label=printable(d.get(6, b"")), say=printable(d.get(7, b"")))
    if port == 71:
        near = [dict(fields(v)).get(1) for n, v in f if n == 4 and isinstance(v, bytes)]
        return dict(e, kind="neighbours", count=len(near), links=[[e["id"], f"!{n:08x}"] for n in near if isinstance(n, int) and n])
    if port == 70:
        # Somebody measures a way through the network: the nodes on it, as far as it got.
        way = []
        for n, v in f:
            if n == 1 and isinstance(v, bytes):
                way += struct.unpack(f"<{len(v) // 4}I", v) if len(v) % 4 == 0 else []
        if outer.get(6):
            return dict(e, kind="trace", links=pairs([f"!{n:08x}" for n in way]))
        return dict(e, kind="trace", links=pairs([e["id"]] + [f"!{n:08x}" for n in way]))
    return dict(e, kind="heard")


# ---- MeshCore

PUBLIC = bytes.fromhex("8b3387e9c5cdea6ac9e5edbaa115cd72")
NODE = {1: "Client", 2: "Repeater", 3: "Room server", 4: "Sensor"}


def known_channels():
    """Public channels: their key follows from the name, which is in a list that everybody may extend."""
    if not CATALOGUE:
        CATALOGUE.append(("Public", PUBLIC, False))
        try:
            with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "meshcore-channels.txt"), encoding="utf-8") as f:
                CATALOGUE.extend((n, hashlib.sha256(n.encode()).digest()[:16], False) for n in f.read().split("\n") if n.startswith("#"))
        except OSError:
            pass
    return CATALOGUE


CATALOGUE = []


def meshcore_channels():
    v = list(known_channels())
    for name, key in keys():
        # Channels with a hash sign are public, their key follows from the name.
        k = key_bytes(key) if key else hashlib.sha256(name.encode()).digest()[:16] if name.startswith("#") else b""
        if len(k) in (16, 32):
            v.append((name, k, bool(key)))
    return v


def meshcore(p):
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    if len(p) < 3 or p[0] >> 6:
        return None
    route, kind = p[0] & 3, p[0] >> 2 & 15
    i = 5 if route in (0, 3) else 1
    if i >= len(p) or p[i] >> 6 == 3:
        return None
    size, hops = (p[i] >> 6) + 1, p[i] & 63
    path, body = p[i + 1:i + 1 + size * hops], p[i + 1 + size * hops:]
    if len(path) != size * hops or not body:
        return None
    e = {"net": "meshcore", "packet": hashlib.sha256(bytes([kind]) + body).hexdigest()[:16]}
    if route < 2:
        e["hops"] = hops
        if hops:
            e["path"] = [path[k:k + size].hex() for k in range(0, len(path), size)]
    if kind == 4 and len(body) >= 101:
        pub, stamp, sign, app = body[:32], body[32:36], body[36:100], body[100:]
        try:
            Ed25519PublicKey.from_public_bytes(pub).verify(sign, pub + stamp + app)
        except (InvalidSignature, ValueError):
            return None
        e.update(id=pub[:6].hex(), kind="node", role=NODE.get(app[0] & 15))
        k = 1
        if app[0] & 16:
            lat, lon = struct.unpack("<ii", app[k:k + 8])
            k += 8
            if lat or lon:
                e.update(lat=lat / 1e6, lon=lon / 1e6)
        k += 2 * bool(app[0] & 32) + 2 * bool(app[0] & 64)
        if app[0] & 128:
            e["name"] = printable(app[k:].split(b"\0")[0])
        return e
    if kind == 5 and len(body) >= 19 and (len(body) - 3) % 16 == 0:
        for name, key, own in meshcore_channels():
            if hashlib.sha256(key).digest()[0] != body[0] or hmac.new(key.ljust(32, b"\0"), body[3:], hashlib.sha256).digest()[:2] != body[1:3]:
                continue
            d = Cipher(algorithms.AES(key[:16]), modes.ECB()).decryptor()
            plain = d.update(body[3:]) + d.finalize()
            try:
                who, sep, text = printable(plain[5:].split(b"\0")[0]).partition(": ")
            except UnicodeDecodeError:
                continue
            if plain[4] >> 2 == 0 and sep:
                return dict(e, id=who, name=who, kind="chat", channel=name, message=text.strip(), **({"own": True} if own else {}))
    # Who sent the rest is not written in the open. An unknown channel is worth a line, so that its name can be entered.
    if kind == 5 and len(body) >= 19 and (len(body) - 3) % 16 == 0:
        return {"net": "meshcore", "id": f"channel {body[0]:02x}", "packet": e["packet"], "kind": "unknown", "hash": f"{body[0]:02x}"}
    return None


# ---- MeshCom

CALL = re.compile(r"^[A-Z0-9]{3,7}(-\d{1,2})?$")


def degrees(s, half, width):
    return (int(s[:width]) + float(s[width:]) / 60) * (-1 if half in "SW" else 1)


def meshcom(p):
    if p[:3] == b"<\xff\x01":
        return lora_aprs(p)
    if len(p) < 16 or p[0] not in b":!@":
        return None
    end = p.find(b">", 6, 127)
    stop = p.find(p[:1], end + 1, end + 130)
    zero = p.find(b"\0", stop + 1)
    if min(end, stop, zero) < 0 or len(p) < zero + 5 or sum(p[:zero + 3]) & 0xFFFF != p[zero + 3] << 8 | p[zero + 4]:
        return None
    path, to = p[6:end].decode("ascii", "replace").split(","), p[end + 1:stop].decode("ascii", "replace").split(",")[-1]
    if not CALL.match(path[0]):
        return None
    e = {"net": "meshcom", "id": path[0], "packet": p[:5].hex(), "hops": len(path) - 1, "via_internet": bool(p[5] & 0x80) or None}
    if len(path) > 1:
        e["path"] = path[1:]
    text = printable(p[stop + 1:zero])
    if p[0] == ord(":"):
        if re.match(r"^\{(CET|SET|MCP|mcp|ping|pong)\}|^RM1 ", text) or re.search(r":(ack|rej|sto)\d+", text):
            return dict(e, kind="heard")
        text = re.sub(r"\{\d{3}\}?$", "", text).strip()
        if to == "*":
            e["channel"] = "*"
        elif to.isdigit():
            e["channel"] = to
        else:
            e["to"] = to
        return dict(e, kind="chat", message=text)
    if p[0] == ord("!"):
        m = re.match(r"^(\d{4}\.\d\d)([NS])(.)(\d{5}\.\d\d)([EW])(.)(.*)$", text, re.S)
        if not m:
            return dict(e, kind="heard")
        e.update(kind="position", lat=degrees(m[1], m[2], 2), lon=degrees(m[4], m[5], 3), symbol=m[3] + m[6])
        note = re.split(r"/(?:[A-Z]=|N[1-9])", m[7])[0]
        e["say"] = note.strip()
        tail = dict(re.findall(r"/([A-Z])=(-?[\d.]+)", m[7]))
        if "A" in tail:
            e["alt"] = round(float(tail["A"]) * 0.3048)
        e["values"] = {name: float(tail[k]) for k, name in (("B", "battery"), ("P", "pressure"), ("H", "humidity"), ("T", "temperature")) if k in tail}
        return e
    return dict(e, kind="heard")


# ---- LoRa APRS and FANET

def lora_aprs(p):
    if p[:3] != b"<\xff\x01":
        return None
    # The hub understands plain APRS lines itself.
    return {"net": "aprs", "line": printable(p[3:].split(b"\0")[0]).replace("\n", " ")}


FLYING = ["Other", "Paraglider", "Hang glider", "Balloon", "Glider", "Powered aircraft", "Helicopter", "Drone"]


def fanet(p):
    if len(p) < 5:
        return None
    kind, i = p[0] & 63, 4
    e = {"net": "fanet", "id": f"{p[1]:02X}{p[3]:02X}{p[2]:02X}", "packet": hashlib.sha256(p).hexdigest()[:16]}
    if p[0] & 128:
        ext = p[i]
        i += 1 + 3 * bool(ext & 32) + 4 * bool(ext & 16)
        if ext & 32:
            e["to"] = "single"
    b = p[i:]
    place = lambda b: (int.from_bytes(b[:3], "little", signed=True) / 93206, int.from_bytes(b[3:6], "little", signed=True) / 46603)
    if kind == 1 and len(b) >= 11:
        e["lat"], e["lon"] = place(b)
        v = b[6] | b[7] << 8
        speed = (b[8] & 127) * (5 if b[8] & 128 else 1) * 0.5
        e.update(kind="position", alt=(v & 2047) * (4 if v & 2048 else 1), role=FLYING[v >> 12 & 7], speed=speed, course=b[10] * 360 / 256)
        return e if abs(e["lat"]) <= 90 else None
    if kind == 2:
        return dict(e, kind="node", name=printable(b))
    if kind == 3 and len(b) > 1 and "to" not in e:
        return dict(e, kind="chat", channel="FANET", message=printable(b[1:]))
    if kind == 4 and len(b) >= 7:
        e["lat"], e["lon"] = place(b[1:])
        k, out = 7, {}
        if b[0] & 64 and k < len(b):
            out["temperature"] = int.from_bytes(b[k:k + 1], "little", signed=True) / 2
            k += 1
        if b[0] & 32 and k + 2 < len(b):
            wind = lambda x: (x & 127) * (5 if x & 128 else 1) * 0.2
            out.update(wind_direction=round(b[k] * 360 / 256), wind_speed=round(wind(b[k + 1]) / 3.6, 1))
        return dict(e, kind="position", role="Weather station", values=out)
    return dict(e, kind="heard")


# ---- Reticulum through RNode

# Announces carry the hash of what a destination is; these are the common ones.
ASPECTS = {hashlib.sha256(n.encode()).digest()[:10]: n for n in ("lxmf.delivery", "lxmf.propagation", "nomadnetwork.node", "rnstransport.remote.management", "rnstransport.probe")}
PURPOSE = {"lxmf.delivery": "messenger", "lxmf.propagation": "message store", "nomadnetwork.node": "Nomad Network node", "rnstransport.remote.management": "transport node", "rnstransport.probe": "transport node"}
KINDS = {0: "data", 2: "link request", 3: "proof"}
halves = {}


def unpack_name(b):
    """The display name of LXMF: either the bytes themselves or the first item of a small msgpack list."""
    if not b:
        return None
    if 0x91 <= b[0] <= 0x9F and len(b) > 1:
        t, i = b[1], 2
        if 0xA0 <= t <= 0xBF:
            n = t & 31
        elif t in (0xC4, 0xD9) and len(b) > 2:
            n, i = b[2], 3
        elif t == 0xC0:
            return None
        else:
            return None
        return printable(b[i:i + n]) or None
    return printable(b) or None


def reticulum(p, now=None):
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    # RNode puts one byte in front: a random number in the upper half, bit 0 when the packet needs two frames.
    if len(p) < 2 or p[0] & 0x0E:
        return None
    now = now or time.time()
    for k in [k for k, (_, t) in halves.items() if now - t > 10]:
        del halves[k]
    if p[0] & 1:
        old = halves.pop(p[0], None)
        if not old or now - old[1] > 10:
            halves[p[0]] = (p[1:], now)
            return None
        p = bytes([p[0]]) + old[0] + p[1:]
    p = p[1:]
    flags = p[0]
    packet = hashlib.sha256(p[2:]).hexdigest()[:16]
    if flags & 0x80:
        # Either a network with an access code, which masks everything, or something else on this frequency.
        return None
    two, ratchet, kind = flags >> 6 & 1, flags >> 5 & 1, flags & 3
    i = 2 + 16 * (1 + two)
    if len(p) < i + 1:
        return None
    dest, body, hops = p[i - 16:i], p[i + 1:], p[1]
    # Nothing goes further than 128 hops, and only packets on a known way name the next station.
    if hops > 128 or two != flags >> 4 & 1:
        return None
    if kind != 1:
        return {"net": "reticulum", "id": KINDS[kind], "packet": packet, "kind": "traffic", "what": KINDS[kind], "hops": hops}
    k = 64 + 10 + 10 + 32 * ratchet
    if len(body) < k + 64:
        return None
    pub, name, rnd = body[:64], body[64:74], body[74:84]
    sign, app = body[k:k + 64], body[k + 64:]
    identity = hashlib.sha256(pub).digest()[:16]
    if hashlib.sha256(name + identity).digest()[:16] != dest:
        return None
    try:
        Ed25519PublicKey.from_public_bytes(pub[32:]).verify(sign, dest + pub + name + rnd + body[84:k] + app)
    except (InvalidSignature, ValueError):
        return None
    aspect = ASPECTS.get(name)
    e = {"net": "reticulum", "id": dest.hex(), "packet": packet, "kind": "node", "role": PURPOSE.get(aspect, "destination"), "hops": hops}
    if aspect in ("lxmf.delivery", "nomadnetwork.node"):
        try:
            e["name"] = unpack_name(app)
        except UnicodeDecodeError:
            pass
    return e


# ---- events

READ = {"meshtastic": meshtastic, "meshcore": meshcore, "meshcom": meshcom, "lora-aprs": lora_aprs, "fanet": fanet, "reticulum": reticulum}
NAMES = {"meshtastic": "Meshtastic", "meshcore": "MeshCore", "meshcom": "MeshCom", "fanet": "FANET", "reticulum": "Reticulum"}
UNITS = {"battery": ("", " %"), "temperature": ("", " °C"), "humidity": ("", " % rH"), "pressure": ("", " hPa"), "wind_speed": ("wind ", " m/s"), "voltage": ("", " V")}


def sentence(e):
    """One readable line for the log."""
    who = e.get("name") or e["id"]
    k, where = e["kind"], f"{NAMES[e['net']]}"
    if k == "traffic":
        return f"{where}: {parts_traffic(e)}"
    if k == "chat":
        return f"[{e['channel'] if 'channel' in e else '→ ' + e.get('to', '')}] {who}: {e['message']}"
    values = ", ".join(f"{UNITS[n][0]}{v:g}{UNITS[n][1]}" for n, v in (e.get("values") or {}).items() if n in UNITS)
    parts = {"node": e.get("role"), "position": ", ".join(x for x in (e.get("say"), f"{e['alt']:.0f} m" if e.get("alt") else None, values) if x), "telemetry": values, "waypoint": f"{e.get('label', '')} {e.get('say', '')}".strip(), "closed": "not public", "unknown": "message in a channel whose name is not known", "neighbours": f"{e.get('count')} neighbours"}
    return f"{where} {who}{': ' + parts[k] if parts.get(k) else ''}"


seen = {}


def parts_traffic(e):
    return f"encrypted {e.get('what')}" + (f", {e['hops']} hops" if e.get("hops") else "")


def handle(frame, net, now=None):
    """The event for a frame of lorarx, or None."""
    now = now or time.time()
    words = RADIO[net][2]
    if not frame.get("crc") or words and frame.get("net") not in words:
        return None
    try:
        e = READ[net](base64.b64decode(frame["payload"]))
    except (ValueError, IndexError, struct.error, UnicodeDecodeError):
        return None
    if not e:
        return None
    if e["net"] == "aprs":
        return e
    e.pop("links", None)
    # Every node repeats what it hears.
    for k in [k for k, t in seen.items() if now - t > 900]:
        del seen[k]
    # Closed messages and mere signs of life count once in a while.
    packet = f"{e['id']}{e['kind']}" if e["kind"] in ("closed", "heard", "unknown") else e["packet"]
    if packet in seen:
        return None
    seen[packet] = now
    lat, lon = e.pop("lat", None), e.pop("lon", None)
    if lat is not None and not (abs(lat) <= 90 and abs(lon) <= 180 and (abs(lat) > 0.01 or abs(lon) > 0.01)):
        lat = lon = None
    alt = e.pop("alt", None)
    text = sentence(dict(e, alt=alt))
    e["sf"] = frame.get("sf")
    data = {k: v for k, v in e.items() if v not in (None, "", {}) and k not in ("id", "name", "packet")}
    return {"category": "mesh", "source": None if e["kind"] in ("unknown", "traffic") else e["id"], "name": e.get("name") or None, "lat": lat, "lon": lon, "alt": alt, "snr": frame.get("snr"), "valid": True, "text": text, "data": data}


# ---- every transmission, for the statistics

BANDWIDTH = {6: 62.5, 7: 125, 8: 250}
MESHCORE_KINDS = ["request", "response", "direct", "ack", "advert", "channel", "data", "login", "path", "trace", "multipart", "control"]
LOGGED = ("meshtastic", "meshcore", "meshcom", "reticulum")
# Symbols before the header.
PREAMBLE = {"meshtastic": 16, "meshcore": 16, "meshcom": 32, "reticulum": 18}


def air_time(size, sf, khz, cr, preamble=16):
    """Milliseconds on the air, from the data sheets of the LoRa chips (explicit header, checksum)."""
    symbol = 2 ** sf / khz
    low = 2 * (symbol > 16)
    blocks = max(0, math.ceil((8 * size - 4 * sf + 44) / (4 * (sf - low))))
    return round((preamble + 4.25 + 8 + blocks * cr) * symbol, 1)


def transmission(frame, net):
    """What a frame says about the network: size, time on the air, kind and way. Who writes to whom is left out.

    "relay" is the station that was heard, which is seldom the one that wrote the packet; the signal strength is its."""
    if net not in LOGGED or frame.get("net") not in RADIO[net][2]:
        return None
    try:
        p = base64.b64decode(frame.get("payload") or "")
    except ValueError:
        return None
    if not p:
        return None
    sf, cr = int(frame.get("sf") or RADIO[net][1][0]), int(frame.get("cr") or 5)
    d = {"net": net, "ok": bool(frame.get("crc")), "kind": "damaged", "size": len(p), "sf": sf, "ms": air_time(len(p), sf, BANDWIDTH[RADIO[net][0]], cr if cr > 4 else cr + 4, PREAMBLE[net]), "frame": hashlib.sha256(p).hexdigest()[:16]}
    if d["ok"]:
        try:
            d.update(READ_WAY[net](p) or {"kind": "unidentified"})
        except (ValueError, IndexError, struct.error, UnicodeDecodeError):
            d["kind"] = "unidentified"
    return {"category": "transmission", "snr": frame.get("snr"), "valid": d["ok"], "text": "", "data": {k: v for k, v in d.items() if v not in (None, [])}}


def way_meshcore(p):
    route, kind = p[0] & 3, p[0] >> 2 & 15
    i = 5 if route in (0, 3) else 1
    if len(p) < 3 or p[0] >> 6 or i >= len(p) or p[i] >> 6 == 3:
        return None
    size, hops = (p[i] >> 6) + 1, p[i] & 63
    path, body = p[i + 1:i + 1 + size * hops], p[i + 1 + size * hops:]
    if len(path) != size * hops or not body:
        return None
    d = {"kind": MESHCORE_KINDS[kind] if kind < len(MESHCORE_KINDS) else "other", "packet": hashlib.sha256(bytes([kind]) + body).hexdigest()[:16], "raw": p.hex()}
    if route in (0, 3) and p[1:3] != b"\0\0":
        d["scope"] = p[1:3].hex()
    source = None
    if kind == 4:
        e = meshcore(p)
        if not e:
            return None
        source = d["source"] = e["id"]
    # Direct packets carry the way that is still ahead, and a trace carries measured values there.
    if route > 1 or kind == 9:
        d["route"] = "direct"
        if kind == 4 and not hops:
            d.update(relay=source, hops=0)
        return d
    way = [path[k:k + size].hex() for k in range(0, len(path), size)]
    return dict(d, route="flood", hops=hops, path=way, relay=way[-1] if way else source)


def way_meshtastic(p):
    e = meshtastic(p)
    if not e:
        return None
    d = {"kind": e["kind"], "packet": e["packet"], "source": e["id"], "hops": e.get("hops"), "links": e.get("links")}
    # The last byte of the number of the node that repeated it; older firmware leaves it empty.
    if e.get("hops"):
        d["relay"] = f"{p[15]:02x}" if p[15] else None
    elif e.get("hops") == 0 and not e.get("via_internet"):
        d["relay"] = e["id"]
    return d


def way_meshcom(p):
    e = meshcom(p)
    if not e or e["net"] != "meshcom":
        return None
    way = [e["id"]] + e.get("path", [])
    return {"kind": e["kind"], "packet": e["packet"], "source": e["id"], "hops": e["hops"], "links": pairs(way), "relay": None if e.get("via_internet") else way[-1]}


def way_reticulum(p):
    # The first half of a long packet says nothing yet.
    if p[0] & 1:
        return {"kind": "part"} if not p[0] & 0x0E else None
    e = reticulum(p)
    if not e:
        return None
    d = {"kind": "announce" if e["kind"] == "node" else e["what"], "packet": e["packet"], "hops": e["hops"]}
    if e["kind"] == "node":
        d.update(source=e["id"], relay=e["id"] if not e["hops"] else None)
    return d


READ_WAY = {"meshcore": way_meshcore, "meshtastic": way_meshtastic, "meshcom": way_meshcom, "reticulum": way_reticulum}


def main():
    net, rate = sys.argv[1], sys.argv[2]
    band, factors, _ = RADIO[net]
    cmd = ["lorarx", "-i", "/dev/stdin", "-f", "f32", "-r", rate, "-Q", "-j", "/dev/stdout"]
    for sf in factors:
        cmd += ["-s", str(sf), "-b", str(band)]
    with subprocess.Popen(cmd, stdin=sys.stdin.buffer, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as p:
        for line in p.stdout:
            try:
                frame = json.loads(line)
                sent = transmission(frame, net)
                if sent:
                    print(json.dumps(sent), flush=True)
                e = handle(frame, net)
            except ValueError:
                continue
            if e and e.get("net") == "aprs":
                print("[0] " + e["line"] if net == "lora-aprs" else json.dumps({"category": "aprs", "text": e["line"], "valid": True, "source": e["line"].partition(">")[0], "data": {}}), flush=True)
            elif e:
                print(json.dumps(e, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
