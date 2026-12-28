#!/usr/bin/env python3
"""Makes the list of local clubs (Ortsverbaende) of the DARC for the map: name, DOK, frequencies, place and page.

    scripts/make-clubs.py WORK_DIRECTORY > clubs.tsv      then put clubs.tsv into the data directory of the hub

Everything that was loaded stays in WORK_DIRECTORY, so a second run goes on where the first one ended; with --stored
behind it, it uses only what is there. Pages are
loaded one after another with pauses, because it is the server of a club: the first run takes about an hour.

Frequencies come, in this order, from the page of the club, from the list of its district, and from a list for all
of Germany of 2010 (marked with its year). Only simplex channels count: repeaters have their own marks on the map.
The place is that of the town in the name, or in the middle of the postcode area of the meeting place, not a house.
Names of people are not stored. The list is not part of this repository, because it was put together by others.
"""
import csv, html, io, math, re, subprocess, sys, time, unicodedata, urllib.request, zipfile
from collections import defaultdict
from pathlib import Path

DARC = 'https://www.darc.de/der-club/distrikte/'
FILES = 'https://www.darc.de/fileadmin/filemounts/distrikte/'
# Lists kept by districts, and how old they are.
PAGES = {'c': 'ov-treffpunkte-ov-frequenzen-ovs-in-muenchen-und-umgebung', 'd': 'frequenzen', 'l': 'ov-frequenzen', 'q': 'ov-frequenzen-im-distrikt-q', 'y': 'frequenzen'}
HESSE = FILES + 'f/Distrikt-F_allg/F-OV-Ansprechfrequenzen-041123-.pdf'
OLD = FILES + 'l/OV-Frequenzen/OV-Frequenzen.pdf'
GEO = {'places.zip': 'https://download.geonames.org/export/dump/DE.zip', 'postcodes.zip': 'https://download.geonames.org/export/zip/DE.zip'}
WORK = Path(sys.argv[1])


def load(name, url):
    """A file of the working directory, loaded when it is missing."""
    f = WORK / name
    if not f.exists() or not f.stat().st_size:
        f.parent.mkdir(parents=True, exist_ok=True)
        t = time.time()
        r = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; club-list)'})
        with urllib.request.urlopen(r, timeout=60) as h:
            f.write_bytes(h.read(40_000_000))
        if 'darc.de' in url:
            time.sleep(max(2.5, 1.5 * (time.time() - t)))
    return f


def text(page):
    """What can be read on a page, without the menus above it."""
    i = page.find('TYPO3SEARCH_begin')
    page = re.sub(r'<(script|style)\b.*?</\1>', ' ', page[max(i, 0):], flags=re.S)
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', page)))


NUMBER = re.compile(r'(?<![\d.,])(14[45]|43[0-4])[.,]\s?(\d{2,3})(?:[.,]?(\d{1,2}))?(?![\d])\s*(R\b)?')


def channels(s, listed=False):
    """Simplex channels in a text, in kHz with their position. Not the common calling and APRS channels."""
    for m in NUMBER.finditer(s):
        digits = (m[2] + (m[3] or '')).ljust(5, '0')[:5]
        khz = int(m[1]) * 1000 + int(digits) / 100
        simplex = 144500 <= khz < 144800 or 145200 <= khz < 145593.75 or 430000 <= khz < 431000 or 432500 <= khz < 434800
        # A list of a district says that it is one, also in parts of the band that have other uses.
        simplex |= listed and 144800 < khz < 145200
        if simplex and not m[4] and khz not in (145500, 433500):
            yield khz, m


def first_per_band(found):
    out = {}
    for khz in found:
        out.setdefault(khz < 200000, khz)
    return sorted(out.values())


WORDS = re.compile(r'freq|qrg|qrv|kanal|runde|erreich|treff|anruf|simplex|hörbereit|2\s?m\b|70\s?cm', re.I)


def on_page(s, dok):
    """What the club itself says. A channel counts when words around it say that it is where they meet."""
    good, fair = [], []
    for khz, m in channels(s):
        before = s[max(0, m.start() - 90):m.start()]
        other = re.search(r'\b([A-Z]\d\d)\b(?!.*\b[A-Z]\d\d\b)', before)
        if other and other[1] != dok or re.search(r'relais|DB0|DM0|APRS|Eingabe|Fuchs|Contest', s[max(0, m.start() - 30):m.start()], re.I):
            continue
        if re.search(r'(OV|Orts\w*|Club|Haus|Verein\w*)[\s-]*(Anruf)?(freq|qrg|kanal|runde)', before, re.I):
            good.append(khz)
        elif WORDS.search(before):
            fair.append(khz)
    return first_per_band(good + fair)


def by_dok(s):
    """A list of a district: what stands between one DOK and the next one."""
    marks = [m for m in re.finditer(r'\(?\b([A-Z]\d\d)\b\)?', s)]
    out = {}
    for a, b in zip(marks, marks[1:] + [None]):
        v = first_per_band(k for k, _ in channels(s[a.end():b.start() if b else a.end() + 200], True))
        if v:
            out.setdefault(a[1], v)
    return out


def pdf(name, url):
    return subprocess.run(['pdftotext', '-layout', load(name, url), '-'], capture_output=True, text=True, check=True).stdout


def plain(s):
    s = s.lower().replace('ß', 'ss').replace('ä', 'ae').replace('ö', 'oe').replace('ü', 'ue')
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode()
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def km(a, b):
    p, q = math.radians(a[0]), math.radians(b[0])
    h = math.sin((q - p) / 2) ** 2 + math.cos(p) * math.cos(q) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


# States in which a district lies: many towns share a name.
STATES = {'A': '01', 'B': '02', 'C': '02', 'D': '16', 'E': '04 10 06', 'F': '05', 'G': '07', 'H': '06', 'I': '06 03', 'K': '08', 'L': '07', 'M': '10', 'N': '07', 'O': '07',
          'P': '01', 'Q': '09', 'R': '07', 'S': '13', 'T': '02', 'U': '02', 'V': '12', 'W': '14', 'X': '15', 'Y': '11 16', 'Z': ''}


def towns():
    places, codes = defaultdict(list), {}
    with zipfile.ZipFile(load('places.zip', GEO['places.zip'])) as z, z.open('DE.txt') as f:
        for r in csv.reader(io.TextIOWrapper(f, 'utf8'), delimiter='\t', quoting=csv.QUOTE_NONE):
            if r[6] not in ('P', 'A', 'T', 'L', 'H') or r[7] in ('PPLH', 'PPLQ', 'ADM1', 'ADM2'):
                continue
            # Towns first, then districts of towns and communes, then landscapes and rivers.
            rank = {'P': 3, 'A': 2}.get(r[6], 1)
            for i, n in enumerate([r[1]] + r[3].split(',')):
                if n:
                    places[plain(n)].append((rank, int(r[14] or 0), i == 0, r[10], float(r[4]), float(r[5])))
    with zipfile.ZipFile(load('postcodes.zip', GEO['postcodes.zip'])) as z, z.open('DE.txt') as f:
        rows = defaultdict(list)
        for r in csv.reader(io.TextIOWrapper(f, 'utf8'), delimiter='\t', quoting=csv.QUOTE_NONE):
            rows[r[1]].append((plain(r[2]), float(r[9]), float(r[10])))
        for k, v in rows.items():
            codes[k] = v
    return places, codes


def candidates(name, letter, places):
    """Places a club may be named after, best first: by the whole name, otherwise by its parts."""
    n = re.sub(r'\([^)]*\)', ' ', name)
    n = re.sub(r'\b(OV|Ortsverband|Amateurfunk\w*|Funkamateure|Umgebung|und|e\.? ?V\.?|VFDB|Region|Raum|Kreis|Uni\w*|Hochschulen?|Schulen?)\b', ' ', n)
    state = STATES.get(letter, '').split()
    get = lambda words, least: sorted((x for k in {plain(w) for w in words} if len(k) > 2 for x in places.get(k, []) if x[0] >= least and (not state or x[3] in state)), reverse=True)
    # Neustadt/Donau is Neustadt an der Donau.
    long = [n.replace('/', f' {w} ') for w in ('an der', 'am', 'in', 'im')] if '/' in n else []
    return get([n] + long, 1) or get(re.split(r'[-/,&]| am | an der | bei | im | in ', n), 2) or get(re.split(r'[\s/,-]+', n), 2)


def settle(clubs, places):
    """The place of each club. Many towns share a name, so the distance to the rest of the district counts too."""
    found = {dok: candidates(name, dok[0], places) for dok, (name, _) in clubs.items()}
    out = {}
    for letter in {d[0] for d in found}:
        mine = {d: v for d, v in found.items() if d[0] == letter}
        first = [v[0][4:] for v in mine.values() if v]
        if not first:
            continue
        middle = tuple(sorted(x)[len(first) // 2] for x in zip(*first))
        reach = 9999 if letter == 'Z' else 1.3 * sorted(km(middle, x) for x in first)[int(0.9 * (len(first) - 1))]
        for d, v in mine.items():
            # A large town a little outside is likelier than a hamlet of the same name inside.
            far = lambda x: km(middle, x[4:]) / reach
            v = [x for x in v if far(x) <= 2.5]
            if v:
                out[d] = max(v, key=lambda x: math.log10(x[1] + 10) + 3 * x[0] - 3 * max(0, far(x) - 1))[4:]
    return out


MEETING = re.compile(r'(OV-Abend|Clubabend|OV-Lokal|OV-Heim|Clubheim|Vereinsheim|Clubstation|Treff\w*|treffen|Gastst\w+|Restaurant)', re.I)


def main():
    index = load('dist.html', DARC).read_text('utf8', 'replace')
    clubs = {}
    for path, a, b, t in re.findall(r'<b><a href="(/der-club/distrikte/(\w)/ortsverbaende/(\d+)/?)"[^>]*>(.*?)</a></b>', index, re.S):
        name = re.sub(r'\s*\(\w\d+\)\s*$', '', html.unescape(re.sub('<[^>]+>', '', t)).strip())
        clubs.setdefault((a + b).upper(), (re.sub(r'^Ortsverband\s+', '', name), 'https://www.darc.de' + path))
    assert len(clubs) > 500, 'the list of clubs has changed its form'
    lists = {}
    for d, page in PAGES.items():
        got = by_dok(text(load(f'd_{d}.html', f'{DARC}{d}/{page}/').read_text('utf8', 'replace')))
        if d == 'l':
            # Here the DOK stands behind the name, and what follows belongs to it, just as in the others.
            assert len(got) > 15, 'the list of district L has changed its form'
        lists |= {k: v for k, v in got.items() if k[0] == d.upper()}
    lists |= {k: v for k, v in by_dok(pdf('f.pdf', HESSE)).items() if k[0] == 'F'}
    old = by_dok('\n'.join(l for l in pdf('l.pdf', OLD).split('\n') if re.match(r'\s*[A-Z]\d\d\s', l)))
    places, codes = towns()
    named = settle(clubs, places)
    rows, missing = [], 0
    done = {x[0].upper() for x in PAGES} | {'F'}
    for dok, (name, link) in sorted(clubs.items(), key=lambda c: (c[0][0] not in 'RONGK', c[0])):
        s = ''
        # A district with a list of its own needs no other page.
        if (WORK / 'pages' / f'{dok}.html').exists() or dok[0] not in done and '--stored' not in sys.argv:
            try:
                s = text(load(f'pages/{dok}.html', link).read_text('utf8', 'replace'))
            except OSError as e:
                missing += 1
                print(dok, e, file=sys.stderr, flush=True)
                time.sleep(20)
        freqs, since = on_page(s, dok), ''
        # The district may know a second band.
        freqs = first_per_band(freqs + lists.get(dok, []))
        if not freqs and dok in old:
            freqs, since = old[dok], '2010'
        at, parts = named.get(dok), {w for w in plain(name).split() if len(w) > 3}
        for code, town in re.findall(r'\b(\d{5}) ([A-ZÄÖÜ][\wäöüß.-]+)', s):
            near = [c for c in codes.get(code, []) if not at or km(at, c[1:]) < 25]
            # The postcode of a town with the name of the club, never that of somebody's home elsewhere.
            if near and set(plain(town).split()) & parts:
                at = near[0][1:]
                break
        if not at:
            # Named after a landscape: the town where it says that it meets.
            for m in re.finditer(r'\b(\d{5}) [A-ZÄÖÜ]', s):
                if m[1] in codes and MEETING.search(s[max(0, m.start() - 160):m.start()]):
                    at = codes[m[1]][0][1:]
                    break
        rows.append((dok, name, *(f'{x:.3f}' for x in at or ()), *([] if at else ['', '']), ' '.join(f'{k:.10g}' for k in freqs), since, link))
    print('# DOK, name, latitude, longitude, simplex frequencies in kHz, year of an old source, page. Source: darc.de; places: GeoNames, CC BY 4.0')
    for r in sorted(rows):
        print('\t'.join(r))
    print(f'{len(rows)} clubs, {sum(bool(r[4]) for r in rows)} with a frequency, {sum(r[5] != "" for r in rows)} of them of 2010, {sum(not r[2] for r in rows)} without a place, {missing} pages missing', file=sys.stderr)


main()
