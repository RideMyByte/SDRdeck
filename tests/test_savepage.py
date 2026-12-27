import importlib.util, unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("savepage", Path(__file__).parent.parent / "plugins/helpers/savepage.py")
savepage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(savepage)

PNG = b"\x89PNG\r\n\x1a\nrest"
FILES = {
    "https://x.test/a/pic.png": (PNG, "image/png"), "https://x.test/lazy.jpg": (b"\xff\xd8\xff", "image/jpeg"), "https://x.test/evil.png": (b"<html>no picture</html>", "text/html"),
    "https://x.test/s/main.css": (b'@import "more.css"; body{background:url(../a/pic.png)} /* url(gone.png) */', "text/css"), "https://x.test/s/more.css": (b"p{color:red}</style><script>alert(1)</script>", "text/css"),
}


def fetch(url, most):
    if url not in FILES:
        raise OSError(url)
    return (*FILES[url], url)


class Save(unittest.TestCase):
    def page(self, text):
        self.k = savepage.Keeper(fetch)
        return savepage.convert(text, "https://x.test/a/index.html", self.k)

    def test_everything_is_in_one_file(self):
        out, title = self.page('<!DOCTYPE html><html><head><title>Radio &amp; more</title><link rel="stylesheet" href="/s/main.css"></head><body><img src="pic.png" srcset="big.png 2x"><img src="data:image/gif;base64,AA" data-src="/lazy.jpg"><img src="/evil.png"><a href="b.html">B</a><a href="#x">X</a><p>&uuml; &#8211;</p></body></html>')
        self.assertEqual(title, "Radio & more")
        self.assertEqual(out.count("data:image/png;base64"), 2, "picture and background")
        self.assertIn("data:image/jpeg", out)
        self.assertNotIn("srcset", out)
        self.assertIn('href="https://x.test/a/b.html" target="_blank"', out)
        self.assertIn('<a href="#x">', out)
        self.assertIn("<p>&uuml; &#8211;</p>", out)
        self.assertIn("p{color:red}", out)
        self.assertNotIn("alert(1)</script>", out, "a style sheet cannot leave its element")
        self.assertIn('<head><meta charset="utf-8">', out)

    def test_nothing_active_stays(self):
        out, _ = self.page('<body onload="x()"><script>bad()</script><SCRIPT src=//e.test/x.js></SCRIPT><iframe src="https://e.test"><p>in</p></iframe><a href=" javascript:bad()">a</a><a href="data:text/html,x">b</a><form action="https://e.test"><input name=q></form><noscript><p>kept</p></noscript><svg onload=bad()><use href="https://e.test/x.svg#a"></use></svg><meta http-equiv="refresh" content="0;url=https://e.test"><img src=x onerror=bad()><object data="x"><p>o</p></object><base href="https://e.test/"><video src="v.mp4"></video><p>end</p>')
        for bad in ("bad()", "script", "iframe", "e.test", "refresh", "text/html", "<form", "<object", "<video", " on"):
            self.assertNotIn(bad, out)
        self.assertIn("<p>kept</p>", out)
        self.assertIn("<p>end</p>", out)

    def test_only_the_public_internet(self):
        for host in ("127.0.0.1", "192.168.1.1", "10.0.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fe80::1", "0.0.0.0", "localhost"):
            with self.assertRaises(savepage.Refused, msg=host):
                savepage.public(host, 80)
        for url in ("file:///etc/passwd", "ftp://x.test/a", "http://"):
            with self.assertRaises(savepage.Refused, msg=url):
                savepage.once(url, "*/*")

    def test_charsets(self):
        self.assertEqual(savepage.decode("Grüße".encode("latin-1"), "text/html; charset=ISO-8859-1"), "Grüße")
        self.assertEqual(savepage.decode(b'<meta charset="windows-1252">\x80', "text/html")[-1], "€")


if __name__ == "__main__":
    unittest.main()
