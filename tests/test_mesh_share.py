import base64
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

SCRIPT = pathlib.Path(__file__).parents[1] / "plugins/helpers/mesh_share.py"
spec = importlib.util.spec_from_file_location("mesh_share", SCRIPT)
share = importlib.util.module_from_spec(spec)
spec.loader.exec_module(share)
GIVEN = {"url": "wss://mqtt.example.org/mqtt", "region": "DUS", "name": "Test"}


class Share(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "key")

    def test_key_stays_and_is_private(self):
        _, a = share.load_key(self.path)
        _, b = share.load_key(self.path)
        self.assertEqual(a, b)
        self.assertRegex(a, "^(?!00|FF)[0-9A-F]{64}$")
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o600)

    def test_token(self):
        key, public = share.load_key(self.path)
        head, body, sign = share.token(key, public, "mqtt.example.org", 1000).split(".")
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(public)).verify(bytes.fromhex(sign), f"{head}.{body}".encode())
        read = lambda v: json.loads(base64.urlsafe_b64decode(v + "=" * (-len(v) % 4)))
        self.assertEqual(read(head), {"alg": "Ed25519", "typ": "JWT"})
        self.assertEqual(read(body), {"publicKey": public, "iat": 1000, "exp": 4600, "aud": "mqtt.example.org"})

    def test_settings(self):
        c = share.settings(GIVEN)
        self.assertEqual((c["host"], c["port"], c["web"], c["tls"], c["path"], c["audience"]), ("mqtt.example.org", 443, True, True, "/mqtt", "mqtt.example.org"))
        c = share.settings({**GIVEN, "url": "mqtt://localhost:1884"})
        self.assertEqual((c["port"], c["web"], c["tls"]), (1884, False, False))
        for bad in ({"url": "https://example.org"}, {"region": "dus"}, {"region": "DU/"}):
            with self.assertRaises(ValueError):
                share.settings({**GIVEN, **bad})

    def test_message(self):
        d = {"raw": "1501aa" + "00" * 20, "time": 1798416000123, "snr": 4.26, "ms": 312.3, "kind": "channel", "packet": "ab" * 8}
        m = share.packet(share.settings(GIVEN), "AB" * 32, d)
        self.assertEqual((m["raw"][:6], m["packet_type"], m["route"], m["SNR"], m["len"], m["direction"]), ("1501AA", "5", "F", "4.3", "23", "rx"))
        self.assertTrue(m["timestamp"].endswith("+00:00"))
        self.assertNotIn("RSSI", m, "not known in dBm")
        self.assertEqual(share.packet(share.settings(GIVEN), "", {**d, "raw": "12" + d["raw"][2:]})["route"], "D")

    def test_bad_settings_end_with_a_word(self):
        r = subprocess.run([sys.executable, SCRIPT, self.path], input='{"url":"x"}\n', capture_output=True, text=True, timeout=30)
        self.assertEqual((r.returncode, json.loads(r.stdout)["state"]), (1, "error"))
        self.assertNotIn("Traceback", r.stderr)


if __name__ == "__main__":
    unittest.main()
