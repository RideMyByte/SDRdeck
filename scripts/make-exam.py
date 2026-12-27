#!/usr/bin/env python3
"""Picks the questions named in web/src/knowledge.ts from the machine readable question catalogue of the
Bundesnetzagentur and writes them as plain text to web/src/exam.json.
Usage: make-exam.py fragenkatalog4.json   (from https://www.bundesnetzagentur.de/amateurfunk, Datenlizenz Deutschland by-2-0)"""
import json, re, sys
from pathlib import Path
root = Path(__file__).resolve().parent.parent
want = {n for m in re.findall(r"'((?:[A-Z]{2}\d{3} ?)+)'", (root / 'web/src/knowledge.ts').read_text()) for n in m.split()}
UNIT = {'kilo': 'k', 'mega': 'M', 'giga': 'G', 'milli': 'm', 'centi': 'c', 'micro': 'µ', 'hertz': 'Hz', 'meter': 'm', 'watt': 'W', 'decibel': 'dB', 'percent': '%', 'degree': '°', 'second': 's', 'bit': 'bit', 'baud': 'Bd', 'per': '/', 'ppm': 'ppm', 'volt': 'V', 'ohm': 'Ω'}
def unit(s):
    out = ''.join(UNIT[w] for w in re.findall(r'\\(\w+)', s))
    return out
def plain(s):
    s = re.sub(r'\\qtyrange(?:\[[^]]*\])?\{([^}]*)\}\{([^}]*)\}\{([^}]*)\}', lambda m: f'{m[1]} bis {m[2]} {unit(m[3])}', s)
    s = re.sub(r'\\qty(?:\[[^]]*\])?\{([^}]*)\}\{([^}]*)\}', lambda m: f'{m[1]} {unit(m[2])}', s)
    s = re.sub(r'\\unit(?:\[[^]]*\])?\{([^}]*)\}', lambda m: unit(m[1]), s)
    s = re.sub(r'\\enquote\{([^{}]*)\}', r'„\1“', s)
    s = re.sub(r'\\(?:underline|textbf|emph|symup|text|num)\{([^{}]*)\}', r'\1', s)
    s = re.sub(r'\\enquote\{([^{}]*)\}', r'„\1“', s)
    for a, b in ((r'\lambda', 'λ'), (r'\dots', '…'), (r'\cdot', '·'), (r'\approx', '≈'), ('~', ' '), ('$', ''), (r'\%', '%'), (r'\,', ' '), (r'\sqrt{2}', '√2'), (r'\infty', '∞'), (r'\^i', 'î'), ('\\ ', ' ')): s = s.replace(a, b)
    return re.sub(r'\s+', ' ', s).strip()
def walk(s):
    for x in s.get('sections', []): yield from walk(x)
    yield from s.get('questions', [])
out, bad = {}, []
for q in walk(json.loads(Path(sys.argv[1]).read_text())):
    n = q['number']
    if n not in want: continue
    v = [plain(q[k]) for k in ('question', 'answer_a', 'answer_b', 'answer_c', 'answer_d')]
    if any(k.startswith('picture') for k in q) or any(re.search(r'[\\{}$^_]', x) for x in v): bad.append((n, v)); continue
    # class, question, the right answer, three wrong ones
    out[n] = ['NEA'[int(q['class']) - 1], *v]
print(len(out), 'questions; missing:', sorted(want - set(out) - {b[0] for b in bad}), 'not usable:', bad)
(root / 'web/src/exam.json').write_text(json.dumps(dict(sorted(out.items())), ensure_ascii=False, indent=0) + '\n')
