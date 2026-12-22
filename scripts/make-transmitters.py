#!/usr/bin/env python3
"""Makes plugins/helpers/transmitters.tsv: FM and DAB transmitters with power, height and position.

Source: articles of the German Wikipedia about transmitters, CC BY-SA 4.0. The file made from them is under
the same licence. Run by hand now and then; installations use the file and never ask Wikipedia themselves.
Usage: scripts/make-transmitters.py CACHE.json [--offline]
"""
import html, json, re, subprocess, sys, time
from pathlib import Path

API = "https://de.wikipedia.org/w/api.php"
OUT = Path(__file__).resolve().parent.parent / "plugins/helpers/transmitters.tsv"


def ask(args):
    cmd = ["curl", "-sS", "--compressed", "--max-time", "90", "-w", "\n%{http_code} %header{retry-after}", "-A", "SDRdeck/0.1 (self-hosted radio receiver)", "-G", API]
    for k, v in args.items():
        cmd += ["--data-urlencode", f"{k}={v}"]
    for _ in range(8):
        body, _, status = subprocess.run(cmd, capture_output=True, check=True).stdout.decode().rpartition("\n")
        code, _, after = status.partition(" ")
        if code == "200" and "error" not in (j := json.loads(body)):
            return j
        wait = int(after) if after.strip().isdigit() else 60
        print(f"asked to wait ({code}), {wait} s", file=sys.stderr)
        time.sleep(wait + 1)
    sys.exit("the source does not answer")


def download(cache):
    """The cache also keeps how far an interrupted download came."""
    c = json.loads(cache.read_text()) if cache.exists() else {}
    c.setdefault("pages", {}), c.setdefault("next", {})
    while c["next"] is not None:
        j = ask({"action": "query", "generator": "embeddedin", "geititle": "Vorlage:Infobox Sendeanlage", "geinamespace": 0, "geilimit": 50, "prop": "revisions",
                 "rvprop": "content", "rvslots": "main", "format": "json", "formatversion": 2, "maxlag": 5, **c["next"]})
        for p in j.get("query", {}).get("pages", []):
            if "revisions" in p:
                c["pages"][p["title"]] = p["revisions"][0]["slots"]["main"]["content"]
        c["next"] = j.get("continue")
        cache.write_text(json.dumps(c, ensure_ascii=False))
        time.sleep(3)
    return c["pages"]


def plain(s):
    s = re.sub(r"(?s)<!--.*?-->|<ref[^>/]*/>|<ref.*?</ref>", "", s)
    s = re.sub(r"(?i)<br\s*/?>", " ", s)
    s = re.sub(r"\{\{(?:nowrap|0|sortkey|SortKey)\|?([^{}]*)\}\}", r"\1", s)
    s = re.sub(r"\{\{[^{}]*\}\}", "", s)
    s = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"\[https?://\S+\s*([^\]]*)\]", r"\1", s)
    s = html.unescape(re.sub(r"<[^>]+>", "", s)).replace("\xad", "")
    return re.sub(r"\s+", " ", s.replace("'''", "").replace("''", "")).strip()


def rows(table):
    """Cells of a wiki table as text, with cells that span rows or columns repeated."""
    hold, out = {}, []
    for part in re.split(r"(?m)^\|-.*$", table):
        cells, line = [], []
        for m in re.finditer(r"(?ms)^([|!])(?![}+-])(.*?)(?=^[|!]|\Z)", part):
            line += [(c, m[1]) for c in re.split(r"\|\||!!" if m[1] == "!" else r"\|\|", m[2])]
        if not line:
            continue
        head, i = all(k == "!" for _, k in line), 0
        line = [c for c, _ in line]
        while line or i in hold:
            if i in hold:
                n, v = hold.pop(i)
                if n > 1:
                    hold[i] = (n - 1, v)
                cells.append(v)
                i += 1
                continue
            c, a = line.pop(0), ""
            # Attributes stand before a single bar that is not part of a link or template.
            if m := re.match(r"(?s)([^\[\]{}|]*=[^\[\]{}|]*)\|(?!\|)(.*)", c):
                a, c = m[1], m[2]
            span = lambda k: int(x[1]) if (x := re.search(k + r'\s*=\s*"?(\d+)', a)) else 1
            for _ in range(span("colspan")):
                if span("rowspan") > 1:
                    hold[i] = (span("rowspan") - 1, plain(c))
                cells.append(plain(c))
                i += 1
        out.append((head, cells))
    return out


def degrees(s):
    s = s.strip()
    if re.fullmatch(r"-?\d+(\.\d+)?", s):
        return float(s)
    p = s.split("/")
    try:
        v = sum(float(x or 0) / 60**i for i, x in enumerate(p[:3]))
    except ValueError:
        return None
    return -v if p[-1] in "SW" and len(p) > 3 else v


def number(s):
    """First number of a cell; some give a power as '0,1' and some as '100 W'."""
    m = re.search(r"\d+(?:[.,]\d+)?", s)
    return None if not m else float(m[0].replace(",", ".")) / (1000 if re.search(r"\d\s*W\b", s) else 1)


def stations(title, text):
    box = dict(re.findall(r"(?m)^\|\s*([A-Z_0-9]+)\s*=[ \t]*(.*?)[ \t]*$", text))
    lat, lon = degrees(box.get("NS", "")) if box.get("NS") else None, degrees(box.get("EW", "")) if box.get("EW") else None
    if not (lat and lon and 35 < lat < 72 and -25 < lon < 45) or plain(box.get("S_STILL", "")) or plain(box.get("ABRISS", "")):
        return
    high = [float(x.replace(",", ".")) for k in ("T_HOCH_GES", "S_HOCH_GES") for x in re.findall(r"\d+(?:[.,]\d+)?", plain(box.get(k, "")))]
    ground = number(box.get("LAGEPUNKT", "").split("/")[0])
    heads = []
    for m in re.finditer(r"(?ms)^(=+)\s*(.*?)\s*=+\s*$|^\{\|.*?^\|\}", text):
        if m[1]:
            heads = [h for h in heads if h[0] < len(m[1])] + [(len(m[1]), plain(m[2]))]
            continue
        # What was once on the air is listed in the same form.
        if any(re.search(r"(?i)früher|ehemal|histor|geschicht|bis (zu|\d|ende|anfang|mitte)|abgeschaltet|abschaltung|einstell|geplant|vor der|vor \d|alte", h) for _, h in heads):
            continue
        t = rows(m[0])
        top = next((c for h, c in t if h), None)
        col = lambda k: next((i for i, h in enumerate(top) if re.search(k, h, re.I)), None)
        if not top or (erp := col(r"^ERP|Leistung")) is None:
            continue
        freq, block, prog, pi, pat, pol = col(r"^Frequenz"), col(r"^(DAB-?)?Block"), col(r"^Program"), col(r"\bPI\b"), col(r"diagramm"), col(r"^Polari")
        for head, c in t:
            get = lambda i: c[i] if i is not None and i < len(c) else ""
            power = number(get(erp))
            if head or not power or power > 2000:
                continue
            shape, plane = re.search(r"\bN?D\b", get(pat)), re.search(r"^[HV](?:\s*[/+]\s*[HV])?$", get(pol))
            tail = [shape[0] if shape else "", plane[0].replace(" ", "") if plane else "", title, f"{lat:.4f}", f"{lon:.4f}", f"{max(high):g}" if high and max(high) < 700 else "", f"{ground:g}" if ground else ""]
            if block is None and (f := number(get(freq))) and 87.5 <= f <= 108:
                code = re.search(r"\b[0-9A-F]{4}\b", get(pi))
                yield ["fm", f"{f:g}", re.sub(r"\s*\(.*", "", get(prog))[:60], code[0] if code else "", f"{power:g}", *tail]
            elif b := re.search(r"\b(5|6|7|8|9|10|11|12|13)\s?([A-F])\b", get(block)):
                yield ["dab", b[1] + b[2], re.split(r"[:(]| \(", get(block)[b.end():].strip(" -–"))[0][:60], "", f"{power:g}", *tail]


def main():
    cache = Path(sys.argv[1])
    pages = json.loads(cache.read_text())["pages"] if "--offline" in sys.argv else download(cache)
    found = {}
    for title, text in sorted(pages.items()):
        for r in stations(title, text):
            found.setdefault((r[0], r[1], r[7]), r)
    lines = ["\t".join(r) for r in sorted(found.values(), key=lambda r: (r[0], r[7], r[1]))]
    OUT.write_text("# FM and DAB transmitters, from articles of the German Wikipedia (https://de.wikipedia.org/wiki/Vorlage:Infobox_Sendeanlage), CC BY-SA 4.0.\n"
                   "# Made by scripts/make-transmitters.py: kind, MHz or block, programme, RDS code, kW (ERP), pattern, polarisation, article about the transmitter, latitude, longitude, height of the mast in m, ground above sea level in m\n" + "\n".join(lines) + "\n")
    print(len(pages), "articles,", len(lines), "entries,", len({r[7] for r in found.values()}), "transmitters")


if __name__ == "__main__":
    main()
