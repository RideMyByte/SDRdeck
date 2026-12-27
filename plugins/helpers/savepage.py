#!/usr/bin/env python3
"""Keeps a web page for the time without internet: one file with its pictures and styles, without scripts.

savepage.py URL TARGET writes the page to TARGET and says what it is as JSON. Only addresses on the public
internet are asked, so that nobody can look into the own network this way.
"""
import base64, html, http.client, ipaddress, json, re, socket, ssl, sys, time, zlib
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

PAGE, PART, ALL, PARTS, SECONDS = 8 << 20, 10 << 20, 40 << 20, 250, 150
AGENT = "Mozilla/5.0 (X11; Linux) OfflineCopy/1.0"


class Refused(Exception):
    pass


def public(host, port):
    """Addresses of a host; refused if one of them is not on the public internet."""
    found = [i[4][0] for i in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]
    for a in found:
        ip = ipaddress.ip_address(a.split("%")[0])
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if not ip.is_global or ip.is_multicast:
            raise Refused("this address is not on the public internet")
    return found


def dial(host, port):
    # Connects to what was checked; asking for the name again could bring another address.
    error = None
    for a in public(host, port):
        try:
            return socket.create_connection((a, port), 15)
        except OSError as e:
            error = e
    raise error or OSError("no address")


def once(url, accept):
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise Refused("only http and https addresses can be saved")
    port, host = u.port or (443 if u.scheme == "https" else 80), u.hostname.encode("idna").decode()
    s = dial(host, port)
    if u.scheme == "https":
        s = ssl.create_default_context().wrap_socket(s, server_hostname=host)
    c = http.client.HTTPConnection(host, port, timeout=20)
    c.sock = s
    path = quote(urlunsplit(("", "", u.path or "/", u.query, "")), safe="/%:=&?~#+!$,;'@()*[]")
    name = f"[{host}]" if ":" in host else host
    c.request("GET", path, headers={"Host": name if u.port is None else f"{name}:{port}", "User-Agent": AGENT, "Accept": accept, "Accept-Encoding": "gzip", "Accept-Language": "de,en;q=0.7"})
    return c, c.getresponse()


def get(url, most, accept="*/*"):
    """Content, type and final address."""
    for _ in range(6):
        c, r = once(url, accept)
        try:
            if r.status in (301, 302, 303, 307, 308) and r.headers.get("Location"):
                url = urljoin(url, r.headers["Location"])
                continue
            if r.status != 200:
                raise Refused(f"the server answered {r.status} {r.reason}")
            data = r.read(most + 1)
            if r.headers.get("Content-Encoding", "").lower() in ("gzip", "x-gzip"):
                # Never unpacks more than allowed.
                d = zlib.decompressobj(31)
                data = d.decompress(data, most + 1)
            if len(data) > most:
                raise Refused("too large")
            return data, r.headers.get("Content-Type", ""), url
        finally:
            c.close()
    raise Refused("too many redirects")


def kind(data, said):
    said = said.split(";")[0].strip().lower()
    for start, t in ((b"\x89PNG", "image/png"), (b"\xff\xd8", "image/jpeg"), (b"GIF8", "image/gif"), (b"wOF2", "font/woff2"), (b"wOFF", "font/woff")):
        if data.startswith(start):
            return t
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return said if re.fullmatch(r"(image|font|application/(font|x-font|vnd\.ms-fontobject))[\w.+/-]*", said) else None


class Keeper:
    def __init__(self, fetch=get):
        self.fetch, self.seen, self.size, self.missing, self.end = fetch, {}, 0, 0, time.monotonic() + SECONDS

    def load(self, url):
        if url in self.seen:
            return self.seen[url]
        got = None
        if len(self.seen) < PARTS and self.size < ALL and time.monotonic() < self.end:
            try:
                got = self.fetch(url, PART)
                self.size += len(got[0])
            except Exception:  # noqa: BLE001 - a missing picture must not stop the page
                pass
        if got is None:
            self.missing += 1
        self.seen[url] = got
        return got

    def inline(self, url, base):
        url = (url or "").strip()
        if url.startswith("data:"):
            return url if re.match(r"data:(image|font|application/(x-)?font)", url) else None
        url = urljoin(base, url).split("#")[0]
        got = self.load(url) if url.startswith(("http://", "https://")) else None
        t = got and kind(got[0], got[1])
        return f"data:{t};base64,{base64.b64encode(got[0]).decode()}" if t else None

    def css(self, text, base, depth=0):
        def sheet(m):
            got = self.load(urljoin(base, m[1] or m[2])) if depth < 3 else None
            if not got:
                return ""
            inner = self.css(got[0].decode("utf-8", "replace"), got[2], depth + 1)
            return f"@media {m[3].strip()}{{{inner}}}" if m[3].strip() else inner

        def ref(m):
            u = m[2].strip()
            return m[0] if u.startswith("#") else f'url("{self.inline(html.unescape(u), base) or "data:,"}")'

        text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
        text = re.sub(r"""@import\s+(?:url\(\s*["']?([^"')]+)["']?\s*\)|["']([^"']+)["'])([^;]*);""", sheet, text)
        return re.sub(r"""url\(\s*(["']?)(.*?)\1\s*\)""", ref, text, flags=re.S).replace("</", "<\\/")


VOID = {"area", "br", "col", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
# Left out with everything inside, and left out while keeping what is inside.
GONE = {"script", "iframe", "object", "applet", "audio", "video", "template"}
OPEN = {"noscript", "form", "picture", "base", "embed", "frame", "frameset", "source", "track", "portal"}
LAZY = ("data-src", "data-original", "data-lazy-src")


class Page(HTMLParser):
    def __init__(self, base, keeper):
        super().__init__(convert_charrefs=False)
        self.base, self.k, self.out, self.gone, self.style, self.title, self.titled = base, keeper, [], [], False, "", None

    def handle_starttag(self, tag, attrs):
        a = {k: v or "" for k, v in attrs}
        if self.gone:
            if tag == self.gone[-1]:
                self.gone.append(tag)
            return
        if tag in GONE:
            self.gone.append(tag)
            return
        if tag == "base" and a.get("href"):
            self.base = urljoin(self.base, a["href"])
        if tag in OPEN or tag == "meta" and ("charset" in a or "http-equiv" in a):
            return
        if tag == "link":
            rel = a.get("rel", "").lower().split()
            if "stylesheet" in rel and "alternate" not in rel and a.get("href"):
                got = self.k.load(urljoin(self.base, a["href"]))
                if got:
                    media = f' media="{html.escape(a["media"])}"' if a.get("media") not in (None, "", "print") else ' media="print"' if a.get("media") else ""
                    self.out.append(f"<style{media}>{self.k.css(got[0].decode('utf-8', 'replace'), got[2])}</style>")
            return
        if tag == "title" and self.titled is None:
            self.titled = True
        self.style = tag == "style"
        keep = {}
        for k, v in a.items():
            if k.startswith("on") or k in ("srcset", "integrity", "nonce", "crossorigin", "ping", "loading", "formaction", "action", "srcdoc", "background", "target", "rel", *LAZY):
                continue
            if k == "style":
                v = self.k.css(v, self.base)
            elif k in ("href", "xlink:href", "cite"):
                if tag in ("use", "image", "feimage") and not v.startswith("#"):
                    v = self.k.inline(v, self.base) if tag != "use" else None
                elif not v.startswith("#"):
                    v = urljoin(self.base, v.strip())
                    if urlsplit(v).scheme not in ("http", "https", "mailto", "tel"):
                        v = None
                if v is None:
                    continue
            elif k in ("src", "poster", "data"):
                continue
            keep[k] = v
        if tag == "img" or tag == "input" and a.get("src"):
            real = next((a[k] for k in LAZY if a.get(k)), None)
            if not a.get("src") and not real and a.get("srcset"):
                real = a["srcset"].split(",")[0].split()[0]
            src = self.k.inline(real or a.get("src"), self.base)
            if src:
                keep["src"] = src
        if tag == "a" and keep.get("href", "#")[0] != "#":
            keep |= {"target": "_blank", "rel": "noreferrer noopener"}
        self.out.append(f"<{tag}{''.join(f' {k}=' + chr(34) + html.escape(v) + chr(34) for k, v in keep.items() if re.fullmatch(r'[\w:.-]+', k))}>")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if self.gone and self.gone[-1] == tag:
            self.gone.pop()
        elif tag not in VOID and tag not in OPEN and tag not in GONE and not self.gone:
            self.out.append(f"</{tag}>")

    def handle_endtag(self, tag):
        if self.gone:
            if tag == self.gone[-1]:
                self.gone.pop()
            return
        if tag == "title":
            self.titled = False
        self.style = False
        if tag not in OPEN and tag not in VOID:
            self.out.append(f"</{tag}>")

    def text(self, raw):
        if self.gone:
            return
        if self.titled:
            self.title += raw
        self.out.append(self.k.css(raw, self.base) if self.style else raw)

    def handle_data(self, d):
        self.text(d)

    def handle_entityref(self, n):
        self.text(f"&{n};")

    def handle_charref(self, n):
        self.text(f"&#{n};")

    def handle_decl(self, d):
        if d.lower().startswith("doctype"):
            self.out.append(f"<!{d}>")


def decode(data, said):
    m = re.search(r"charset=[\"']?([\w-]+)", said, re.I) or re.search(rb"<meta[^>]+charset=[\"']?([\w-]+)", data[:4096], re.I)
    name = (m[1] if isinstance(m[1], str) else m[1].decode()) if m else "utf-8"
    try:
        return data.decode(name, "replace")
    except LookupError:
        return data.decode("utf-8", "replace")


def convert(text, base, keeper):
    p = Page(base, keeper)
    p.feed(text)
    p.close()
    body = "".join(p.out)
    head = '<meta charset="utf-8"><meta name="referrer" content="no-referrer">'
    # Without a head the browser makes one of its own.
    return re.sub(r"(<head[^>]*>|<html[^>]*>|^)", lambda m: m[0] + head, body, count=1) if re.search(r"<head[ >]", body) is None else re.sub(r"<head(?:\s[^>]*)?>", lambda m: m[0] + head, body, count=1), " ".join(html.unescape(p.title).split())


def main(url, target):
    data, said, url = get(url, PAGE + (PART * 5 if urlsplit(url).path.lower().endswith(".pdf") else 0), "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5")
    if data.startswith(b"%PDF-"):
        name = urlsplit(url).path.rsplit("/", 1)[-1]
        Path(target).write_bytes(data)
        return {"kind": "pdf", "title": name, "url": url, "missing": 0}
    if "html" not in said and not re.match(rb"\s*(<!doctype html|<html)", data[:500], re.I):
        raise Refused("this is not a web page")
    k = Keeper()
    page, title = convert(decode(data, said), url, k)
    Path(target).write_text(page, "utf-8")
    return {"kind": "page", "title": title, "url": url, "missing": k.missing}


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1], sys.argv[2])))
    except Exception as e:  # noqa: BLE001 - shown to whoever wanted the page
        sys.exit(str(e) if isinstance(e, Refused) else f"the page could not be reached: {e}")
