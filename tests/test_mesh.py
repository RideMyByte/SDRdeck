"""Tests of the decoder for LoRa networks: python3 -m unittest discover tests

The frames are made up and built from the published descriptions, not with the code under test."""
import os, sys, tempfile, unittest
import struct, hashlib, hmac, base64
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
def vi(n):
    o = b''
    while True:
        o += bytes([n & 127 | (128 if n > 127 else 0)]); n >>= 7
        if not n: return o
def f(n, v): return vi(n << 3 | 2) + vi(len(v)) + v if isinstance(v, bytes) else vi(n << 3) + vi(v)
def f32(n, v): return vi(n << 3 | 5) + v
DEF = bytes.fromhex('d4f1bb3a20290759f0bcffabcf4e6901')
def mt(src, ident, port, data, to=0xFFFFFFFF, name='LongFast', key=DEF):
    x = 0
    for c in name.encode() + key: x ^= c
    c = Cipher(algorithms.AES(key), modes.CTR(struct.pack('<QII', ident, src, 0))).encryptor()
    return struct.pack('<IIIBBBB', to, src, ident, 3 << 5 | 2, x, 0, 0) + c.update(f(1, port) + f(2, data)) + c.finalize()
meshtastic = [
    mt(0xa1b2c3d4, 1, 4, f(1, b'!a1b2c3d4') + f(2, 'Testknoten Ü'.encode()) + f(3, b'TST') + f(5, 43) + f(7, 2)),
    mt(0xa1b2c3d4, 2, 3, f32(1, struct.pack('<i', 515000000)) + f32(2, struct.pack('<i', 70000000)) + f(3, 120) + f(23, 16)),
    mt(0xa1b2c3d4, 3, 1, 'Grüße an alle 👋'.encode()),
    mt(0xa1b2c3d4, 4, 67, f32(1, struct.pack('<I', 1)) + f(2, f(1, 87) + f32(2, struct.pack('<f', 4.05)) + f32(3, struct.pack('<f', 12.5)))),
    mt(0xa1b2c3d4, 3, 1, 'Grüße an alle 👋'.encode()),
    mt(0xa1b2c3d4, 5, 1, b'private', to=0x01020304), mt(0x0badcafe, 6, 1, b'secret', name='Own', key=bytes(range(16)))]
PUB = bytes.fromhex('8b3387e9c5cdea6ac9e5edbaa115cd72')
def grp(text, key, path=b''):
    p = struct.pack('<IB', 1797000000, 0) + text.encode(); p += b'\0' * (-len(p) % 16)
    c = Cipher(algorithms.AES(key), modes.ECB()).encryptor(); x = c.update(p) + c.finalize()
    return bytes([5 << 2 | 1, len(path)]) + path + hashlib.sha256(key).digest()[:1] + hmac.new(key + bytes(16), x, hashlib.sha256).digest()[:2] + x
sk = Ed25519PrivateKey.from_private_bytes(bytes(range(32))); pk = sk.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
app = bytes([2 | 16 | 128]) + struct.pack('<ii', 51600000, 7100000) + b'Repeater Test'; stamp = struct.pack('<I', 1797000000)
adv = bytes([4 << 2 | 1, 2, 0xAA, 0xBB]) + pk + stamp + sk.sign(pk + stamp + app) + app
bad = bytearray(adv); bad[-1] ^= 1
meshcore = [adv, grp('Anna: Hallo Netz', PUB), grp('Anna: Hallo Netz', PUB, b'\x11\x22'), bytes(bad), grp('Ben: Kanal', hashlib.sha256(b'#test').digest()[:16])]
def mc(t, ident, path, to, text, flags=0x14):
    b = t + struct.pack('<IB', ident, flags) + path.encode() + b'>' + to.encode() + t + text.encode() + b'\0' + bytes([43, 0x88])
    return b + struct.pack('>H', sum(b) & 0xFFFF) + bytes([35, 0xAB, 0x70, 0x7E])
meshcom = [mc(b'!', 0xE9F113AB, 'XX1ABC-1,XX2ABC-2', '*', '5130.00N\\00700.00E-Test#Name/A=000400/B=087/T=21.5'), mc(b':', 77, 'XX1ABC-1', '262', 'Guten Morgen Gruppe{123'), mc(b':', 78, 'XX1ABC-1', '*', 'An alle: ß'), mc(b':', 79, 'XX1ABC-1', '*', '{CET}2026-12-17 01:00:00'), mc(b':', 80, 'XX1ABC-1', 'XX2ABC-2', 'XX2ABC-2 :ack063')]
aprs = [b'<\xff\x01XX1ABC-7>APLT00,WIDE1-1:!5130.00N/00700.00E[Wanderer']
def deg(v, k): return int(v * k).to_bytes(3, 'little', signed=True)
fanet = [bytes([0x41, 0x11, 0x34, 0x12]) + deg(47.5, 93206) + deg(11.2, 46603) + struct.pack('<H', 0x8000 | 1 << 12 | 1500) + bytes([70, 4, 64]), bytes([0x42, 0x11, 0x34, 0x12]) + b'Pilot', bytes([0x44, 0x22, 1, 0]) + bytes([0x60]) + deg(47.6, 93206) + deg(11.3, 46603) + bytes([10, 64, 50, 60])]
ALL = {'meshtastic': (meshtastic, 11, 250000, 0x2B), 'meshcore': (meshcore, 8, 62500, 0x12), 'meshcom': (meshcom, 11, 250000, 0x2B), 'lora-aprs': (aprs, 12, 125000, 0x12), 'fanet': (fanet, 7, 250000, 0xF1)}


sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "plugins", "helpers"))
import mesh


class Mesh(unittest.TestCase):
    def setUp(self):
        mesh.seen.clear()

    def read(self, net):
        frames, sf, _, sync = ALL[net]
        v = [mesh.handle({"crc": 1, "net": sync, "sf": sf, "snr": 3, "payload": base64.b64encode(p).decode()}, net) for p in frames]
        return [e for e in v if e]

    def test_meshtastic(self):
        with tempfile.NamedTemporaryFile("w") as f:
            f.write("Own=AAECAwQFBgcICQoLDA0ODw==\n")
            f.flush()
            os.environ["SDRDECK_MESH_KEYS"] = f.name
            v = self.read("meshtastic")
        del os.environ["SDRDECK_MESH_KEYS"]
        self.assertEqual([e["data"]["kind"] for e in v], ["node", "position", "chat", "telemetry", "closed", "chat"])
        self.assertEqual([e["data"].get("own") for e in v], [None] * 5 + [True], "only the own channel is private")
        self.assertAlmostEqual(v[1]["lat"], 51.5)
        self.assertEqual((v[2]["data"]["message"], v[5]["data"]["channel"]), ("Grüße an alle 👋", "Own"))
        self.assertNotIn("private", str(v[4]))
        self.assertNotIn("01020304", str(v[4]), "the recipient of a closed message is not kept")
        mesh.seen.clear()
        self.assertEqual(self.read("meshtastic")[-1]["data"]["kind"], "closed", "without the key")

    def test_meshcore(self):
        v = self.read("meshcore")
        self.assertEqual([e["text"] for e in v], ["MeshCore Repeater Test: Repeater", "[Public] Anna: Hallo Netz", "[#test] Ben: Kanal"])
        self.assertEqual((v[0]["lat"], v[0]["data"]["hops"]), (51.6, 2))
        p = grp("Cleo: geheim", hashlib.sha256(b"not in the list").digest()[:16])
        e = mesh.handle({"crc": 1, "net": 0x12, "payload": base64.b64encode(p).decode()}, "meshcore")
        self.assertEqual((e["source"], e["data"]["kind"]), (None, "unknown"))
        self.assertNotIn("geheim", str(e))

    def test_meshcom(self):
        v = self.read("meshcom")
        self.assertEqual([e["data"].get("message") for e in v], [None, "Guten Morgen Gruppe", "An alle: ß", None])
        self.assertEqual((v[0]["alt"], v[0]["data"]["values"]["temperature"], v[1]["data"]["channel"]), (122, 21.5, "262"))

    def test_others(self):
        self.assertEqual(self.read("lora-aprs")[0]["line"], "XX1ABC-7>APLT00,WIDE1-1:!5130.00N/00700.00E[Wanderer")
        v = self.read("fanet")
        self.assertEqual((v[0]["data"]["role"], v[0]["alt"], v[0]["data"]["speed"], v[1]["name"]), ("Paraglider", 1500, 35, "Pilot"))

    def test_reticulum(self):
        key = Ed25519PrivateKey.generate()
        x = os.urandom(32)
        pub = x + key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        name = hashlib.sha256(b"lxmf.delivery").digest()[:10]
        dest = hashlib.sha256(name + hashlib.sha256(pub).digest()[:16]).digest()[:16]
        rnd, app = os.urandom(10), bytes([0x92, 0xA4]) + b"Anna" + bytes([0xC0])
        sign = key.sign(dest + pub + name + rnd + app)
        announce = bytes([0x01, 3]) + dest + b"\0" + pub + name + rnd + sign + app
        frame = lambda p: {"crc": 1, "net": 0x12, "sf": 8, "payload": base64.b64encode(p).decode()}
        e = mesh.handle(frame(bytes([0x50]) + announce), "reticulum")
        self.assertEqual((e["source"], e["name"], e["data"]["role"], e["data"]["hops"]), (dest.hex(), "Anna", "messenger", 3))
        self.assertEqual(e["text"], "Reticulum Anna: messenger")
        # A changed name breaks the signature.
        self.assertIsNone(mesh.handle(frame(bytes([0x60]) + announce.replace(b"Anna", b"Bert")), "reticulum"))
        # Too long for one frame: two frames with the same header byte.
        app2 = app + b"x" * 200
        long = bytes([0x01, 3]) + dest + b"\0" + pub + name + rnd + key.sign(dest + pub + name + rnd + app2) + app2
        self.assertIsNone(mesh.handle(frame(bytes([0x71]) + long[:200]), "reticulum"))
        self.assertEqual(mesh.handle(frame(bytes([0x71]) + long[200:]), "reticulum")["source"], dest.hex())
        data = mesh.handle(frame(bytes([0x80, 0x00, 1]) + os.urandom(16) + b"\0" + b"geheim" * 5), "reticulum")
        self.assertEqual((data["source"], data["text"]), (None, "Reticulum: encrypted data, 1 hops"))
        for n in range(0, len(long), 7):
            for q in (long[:n], long[:n] + b"\xff" + long[n + 1:]):
                mesh.handle(frame(bytes([0x20]) + q), "reticulum")

    def test_damage(self):
        for net, (frames, sf, _, sync) in ALL.items():
            for p in frames:
                for n in range(0, len(p), 3):
                    for q in (p[:n], p[:n] + bytes([p[n] ^ 0x5A]) + p[n + 1:]):
                        mesh.handle({"crc": 1, "net": sync, "sf": sf, "payload": base64.b64encode(q).decode()}, net)


if __name__ == "__main__":
    unittest.main()
