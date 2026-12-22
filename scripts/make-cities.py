#!/usr/bin/env python3
"""Builds web/public/cities.tsv from GeoNames (CC BY 4.0): cities5000.txt, countryInfo.txt, admin1CodesASCII.txt.
Columns: name, country, region, latitude, longitude, population, other spellings. Largest first."""
import re, sys, unicodedata
d = sys.argv[1]
def norm(s):
    s = s.lower().replace('ß', 'ss').replace('ü', 'ue').replace('ö', 'oe').replace('ä', 'ae')
    return re.sub('[^a-z]', '', unicodedata.normalize('NFD', s))
country = {l.split('\t')[0]: l.split('\t')[4] for l in open(d + '/countryInfo.txt', encoding='utf8') if not l.startswith('#')}
region = {l.split('\t')[0]: l.split('\t')[2] for l in open(d + '/admin1.txt', encoding='utf8')}
rows = []
for l in open(d + '/geo/cities5000.txt', encoding='utf8'):
    f = l.rstrip('\n').split('\t'); pop = int(f[14])
    if f[7] in ('PPLX', 'PPLH', 'PPLQ', 'PPLW'): continue
    seen = {norm(f[1])}; alt = []
    for a in [f[2]] + (f[3].split(',') if pop >= 30000 else []):
        if norm(a) in seen or len(norm(a)) < 3 or not re.fullmatch(r"[A-Za-zÀ-ž '.-]+", a): continue
        seen.add(norm(a)); alt.append(a)
    rows.append((pop, f[1], country.get(f[8], f[8]), region.get(f'{f[8]}.{f[10]}', ''), f'{float(f[4]):.3f}', f'{float(f[5]):.3f}', ','.join(alt)))
rows.sort(key=lambda r: -r[0])
with open('web/public/cities.tsv', 'w', encoding='utf8') as o:
    for p, n, c, r, a, b, x in rows: o.write('\t'.join([n, c, r, a, b, str(p), x]) + '\n')
print(len(rows))
