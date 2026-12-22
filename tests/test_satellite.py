import importlib.util, json, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).parent.parent
spec = importlib.util.spec_from_file_location("satellite", ROOT / "plugins/helpers/satellite.py")
satellite = importlib.util.module_from_spec(spec)
spec.loader.exec_module(satellite)

OUTPUT = """-> Packet from 9k6 FSK downlink
Container: 
    header = Container: 
        addresses = ListContainer: 
            Container: 
                callsign = u'CQ' (total 2)
            Container: 
                callsign = u'TEST1' (total 5)
                ssid = Container: 
                    ssid = 0
        control = 0x03
    info = b'%s' (total 20)
-> Packet from 1k2 downlink
Container: 
    ssid = 3
    battery = 7.91
    temperature = -4
"""


class Satellite(unittest.TestCase):
    def events(self, info):
        return [satellite.describe(b, "Sat") for b in satellite.packets((OUTPUT % info).splitlines(True))]

    def test_text_and_values(self):
        a, b = self.events("Hello, 12 C\\n")
        self.assertEqual((a["source"], a["text"]), ("TEST1", "Sat: Hello, 12 C"))
        self.assertEqual((b["source"], b["text"]), ("Sat", "Sat: battery 7.91, temperature -4"))

    def test_messages_of_the_program_are_no_packets(self):
        seen = ["vmcircbuf_prefs::get :info: failed to open\n", "\n"]
        self.assertEqual(list(satellite.packets(seen)), [])
        broken = ["-> Packet from 4k8 FSK downlink\n", "Could not parse telemetry beacon Error in path\n", "stream read less than specified amount\n"]
        self.assertEqual(list(satellite.packets(seen + broken)), [])
        self.assertEqual(len(list(satellite.packets(seen + broken + (OUTPUT % "Hello").splitlines(True)))), 2)

    def test_binary_data_is_not_shown_as_text(self):
        self.assertEqual(self.events("\\x00\\x8f\\xffA\\x01\\x02")[0]["text"], "Sat: telemetry")

    def test_list_is_complete(self):
        v = json.loads((ROOT / "plugins/satellites.json").read_text())
        self.assertGreater(len(v), 15)
        self.assertEqual(len({s["id"] for s in v}), len(v))
        for s in v:
            self.assertTrue(130e6 < s["freq"] < 440e6 and s["name"])
            if "signal" in s:
                self.assertIn(f"baudrate: {s['signal']['baudrate']}", satellite.description(s))


if __name__ == "__main__":
    unittest.main()
