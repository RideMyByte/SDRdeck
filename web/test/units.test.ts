import { coastAt, locate, pressures, stationAt, stepAt, strongest as strongestIn } from '../src/chart';
import { newest } from '../src/satday';
import { inside, NETWORKS } from '../src/presets';
import test from 'node:test';
import assert from 'node:assert/strict';
(globalThis as any).localStorage = { getItem: () => 'en', setItem() {} };
(globalThis as any).document = { documentElement: {} };
const { freqRange, brief, inARow, moved, searched, since, parseFreq, freqText, km, wav, compass } = await import('../src/format');
const { BANDS, BLOCKS, PRESETS, SCANS, bandAt, dataMode, fromLink, DIGITAL, identify, linkTo, lookAt, metres, PARTS, programMode, snap, square, together, usualMode } = await import('../src/bands');

test('addresses: pages, parts, earlier versions, roles', async () => {
  const { allowed, parse, partsFor } = await import('../src/route');
  const at = (h: string) => { const r = parse(h); return `${r.page}/${r.part}`; };
  assert.deepEqual(['', '#/listen?f=1&m=am', '#/results', '#/results/nodes', '#/results/none', '#/log', '#/plan', '#/bands', '#/constructor', '#/map'].map(at),
    ['listen/', 'listen/', 'results/overview', 'results/nodes', 'results/overview', 'results/overview', 'results/ahead', 'find/bands', 'listen/', 'map/']);
  const as = (h: string, role: any) => { const r = allowed(parse(h), role); return `${r.page}/${r.part}`; };
  assert.deepEqual([as('#/results/calls', 'guest'), as('#/results/calls', 'listener'), as('#/results/nodes', 'guest'), as('#/infos', 'guest'), as('#/station', 'listener'), as('#/system/accounts', 'guest'), as('#/station', 'admin'), as('#/results/check', 'admin'), as('#/settings', 'guest')],
    ['results/overview', 'results/calls', 'results/overview', 'listen/', 'listen/', 'listen/', 'station/', 'results/overview', 'settings/']);
  assert.deepEqual(partsFor('results', 'guest').map((p) => p.id), ['overview', 'messages', 'media', 'weather', 'sondes', 'chat', 'ahead']);
});
test('frequency input', () => {
  const cases: [string, number | null][] = [
    ['145.5', 145.5e6], ['145,500', 145.5e6], ['7074k', 7074e3], ['7074 kHz', 7074e3], ['14.074.500', 14074500], ['7074000', 7074000],
    ['9600', 9600e3], ['1.09 GHz', 1.09e9], ['', null], ['abc', null], ['1.2.3', null],
  ];
  for (const [s, f] of cases) assert.equal(parseFreq(s), f, s);
});
test('a frequency in the search', () => {
  const hit = (q: string, f: number) => { const s = searched(q); return !!s && Math.abs(f - s.near) <= s.width; };
  assert.deepEqual([hit('145.5', 145.5e6), hit('145,5', 145.5875e6), hit('145.5', 145.7e6), hit('145,500', 145.5e6), hit('145,500', 145.525e6)], [true, true, false, true, false]);
  assert.deepEqual([hit('14', 14.074e6), hit('7074 kHz', 7.074e6), hit('14.074.500', 14.0745e6), hit('14', 21e6)], [true, true, true, false]);
  assert.deepEqual([searched('DL1XYZ'), searched('Max'), searched(''), searched('JO31')], [null, null, null, null]);
});
test('ages', () => {
  const h = 3600e3, n = 1e12;
  assert.deepEqual([since(n - h / 2, n), since(n - 5 * h, n), since(n - 29.5 * h, n), since(n - 73 * h, n)], ['30 min', '5 h', '29 h', '3 days']);
});
test('compass', () => assert.deepEqual([0, 44, 350, 180].map(compass), ['N', 'NE', 'N', 'S']));
test('simple view: every kind of radio has texts in both languages', async () => {
  const src = (await import('node:fs')).readFileSync('src/simple.tsx', 'utf8') + (await import('node:fs')).readFileSync('src/about.tsx', 'utf8');
  const i18n = (await import('node:fs')).readFileSync('src/i18n.ts', 'utf8');
  for (const [, k] of src.matchAll(/'(s[A-Z][A-Za-z0-9]+)'/g)) assert.equal(i18n.match(new RegExp(`\\b${k}: '`, 'g'))?.length, 2, k);
  // Searches name ranges of the scanner.
  for (const [, v] of src.matchAll(/scan: \[([^\]]+)\]/g)) for (const id of v.replace(/'/g, '').split(', ')) assert.ok(SCANS.some((r) => r.id === id), id);
});
test('frequency output', () => {
  assert.equal(freqText(446006250), '446.00625 MHz');
  assert.equal(freqText(153000), '153 kHz');
  assert.equal(freqText(98e6), '98.0 MHz');
});
test('band plan is ordered and channels are correct', () => {
  BANDS.forEach((b, i) => assert.ok(b.from < b.to && (!i || BANDS[i - 1].to <= b.from), b.name.en));
  assert.equal(snap(446.02e6), 446.01875e6);
  assert.equal(snap(98.06e6), 98.1e6);
  assert.equal(snap(27.068e6), 27.065e6);
  assert.equal(snap(6.0712e6), 6.07e6);
  for (const p of PRESETS.flatMap((g) => g.presets)) {
    const b = bandAt(p.freq);
    if (b) assert.ok(b.mode === p.mode || p.freq === 14.074e6 || p.freq < 30e6, p.name.en);
  }
});
test('every amateur band has a button, and the whole range has no gaps', () => {
  const ham = PRESETS.find((g) => g.id === 'ham')!.presets;
  for (const b of BANDS.filter((x) => x.group === 'amateur' && !/^(70 cm|23 cm) amateur$/.test(x.name.en))) assert.ok(ham.some((p) => p.freq >= b.from && p.freq <= b.to), b.name.en);
  ham.forEach((p, i) => assert.ok(!i || ham[i - 1].freq < p.freq, p.name.en));
  for (const g of PRESETS) assert.equal(new Set(g.presets.map((p) => p.name.en)).size, g.presets.length, g.id);
  PARTS.forEach((x, i) => assert.ok(x.from < x.to && (!i || PARTS[i - 1].to === x.from), x.name.en));
  assert.ok(PARTS[0].from <= 1e3 && PARTS.at(-1)!.to >= 2e9);
  // A wide part starts at the left edge of the picture, a narrow one lies completely inside and off the middle.
  assert.equal(lookAt({ from: 470e6, to: 694e6, name: PARTS[0].name }, 2e6), 471e6);
  assert.ok(Math.abs(lookAt({ from: 144e6, to: 144.2e6, name: PARTS[0].name }, 2e6) - 144.5e6) < 1);
});
test('digital modes: every frequency of a decoder lies in a band, and is heard in the right way', async () => {
  const { readFileSync } = await import('node:fs');
  for (const m of DIGITAL) for (const id of m.from) {
    const text = readFileSync(`../plugins/${id}.toml`, 'utf8'), list = m.usual ?? JSON.parse(/^frequencies = (\[.*\])/m.exec(text)![1]) as number[];
    assert.ok(list.length > 1, id);
    for (const f of list) { assert.match(metres(f), /^\d+ c?m$/, `${id} ${f}`); assert.equal(dataMode(f, id), id === 'sstv-fm' ? 'nfm' : 'usb', `${id} ${f}`); }
  }
  assert.deepEqual([metres(7.074e6), metres(144.489e6), metres(474.2e3)], ['40 m', '2 m', '630 m']);
});
test('signals are named and tuned correctly', () => {
  const s = (low: number, high: number, peak = (low + high) / 2) => ({ id: 1, active: true, low, high, peak, center: (low + high) / 2, snr: 20, since: 0, last: 0 });
  assert.deepEqual([identify(s(98.61e6, 98.8e6)).freq, identify(s(98.61e6, 98.8e6)).mode], [98.7e6, 'wfm']);
  assert.deepEqual([identify(s(6.0655e6, 6.0745e6, 6070100)).freq, identify(s(6.0655e6, 6.0745e6)).mode], [6.07e6, 'am']);
  const l = identify(s(7.1172e6, 7.1198e6));
  assert.deepEqual([l.freq, l.mode], [7.12e6, 'lsb']);
  assert.equal(identify(s(7.0299e6, 7.0301e6)).mode, 'cw');
});
test('distance', () => assert.ok(Math.abs(km([51.5, 7], [52.5, 7]) - 111.2) < 0.2));

test('signals are only named when position and width fit', () => {
  const s = (low: number, high: number) => identify({ id: 1, active: true, low, high, peak: (low + high) / 2, center: (low + high) / 2, snr: 20, since: 0, last: 0 }).kind;
  assert.equal(s(7.0199e6, 7.0201e6), 'cw');
  assert.equal(s(7.0745e6, 7.0746e6), 'carrier');
  assert.equal(s(14.0745e6, 14.0765e6), 'digital');
  assert.equal(s(7.1172e6, 7.1198e6), 'ssb');
  assert.equal(s(8.5e6, 8.503e6), 'unknown');
  assert.equal(s(98.61e6, 98.8e6), 'broadcast');
});

test('a locator is an area', () => {
  assert.deepEqual(square('JO31'), [[51, 6], [52, 8]]);
  const [a, b] = square('JO31mn')!;
  assert.ok(Math.abs(a[0] - 51.5417) < 1e-3 && Math.abs(b[1] - a[1] - 1 / 12) < 1e-9);
  assert.equal(square('RR73x'), null);
});
test('scan ranges start and end on channels of the band plan', () => {
  for (const r of SCANS) {
    const n = (r.to - r.from) / r.step;
    assert.ok(Math.abs(n - Math.round(n)) < 1e-6, r.id);
    for (const f of [r.from, r.to]) assert.ok(bandAt(f), `${r.id} ${f}`);
    if (bandAt(r.from)!.step === r.step) assert.equal(snap(r.from), Math.round(r.from), r.id);
  }
});
test('DAB blocks', () => {
  const at = (n: string) => BLOCKS.find((b) => b.name === n)!.freq;
  assert.deepEqual(['5A', '5C', '6A', '9D', '12D', '13F'].map(at), [174.928e6, 178.352e6, 181.936e6, 208.064e6, 229.072e6, 239.2e6]);
  assert.equal(BLOCKS.length, 38);
  // One step up always leads to the neighbour.
  for (let i = 1; i < BLOCKS.length; i++) assert.equal(snap(BLOCKS[i - 1].freq + 1712e3), BLOCKS[i].freq);
});
test('channel numbers', async () => {
  const { CHANNELS, place } = await import('../src/labels');
  const at = (l: string) => CHANNELS.find((c) => c.label === l)?.freq;
  assert.deepEqual([at('CB 9'), at('CB 23'), at('CB 40'), at('CB 41'), at('CB 80'), at('PMR 16'), at('Freenet 6')], [27.065e6, 27.255e6, 27.405e6, 26.565e6, 26.955e6, 446.19375e6, 149.1125e6]);
  const m = (freq: number, label: string) => ({ freq, label, mode: 'nfm' as const, kind: 'repeater' as const, note: '', lit: false });
  const v = place([m(50, 'aaaa'), m(52, 'bbbb'), m(60, 'cccc'), m(61, 'dddd'), m(500, 'eeee'), m(9999, 'far')], (f) => f, 600, () => 30);
  // Two rows of labels, then a tick, and no second tick right beside the first.
  assert.deepEqual(v.map((p) => [p.m.label, p.row]), [['aaaa', 0], ['bbbb', 1], ['cccc', -1], ['eeee', 0]]);
});
test('services at fixed times', async () => {
  const { navtexTimes, runs, SERVICES } = await import('../src/services');
  assert.deepEqual(navtexTimes('S'), ['03:00', '07:00', '11:00', '15:00', '19:00', '23:00']);
  assert.equal(navtexTimes('L')[0], '01:50');
  const at = (d: number, h: number, m: number) => Date.UTC(2026, 11, d, h, m);
  const night = SERVICES.find((s) => s.name.en.startsWith('Surface analysis, '))!;
  // 22:00 runs until 22:19, the next one is at 04:30 on the following day.
  assert.deepEqual(runs(night, at(16, 22, 10), at(17, 5, 0)).map((r) => r.from), [at(16, 22, 0), at(17, 4, 30)]);
  for (const s of SERVICES) for (const t of s.at) assert.match(t, /^([01]\d|2[0-3]):[0-5]\d$/);
});

test('every place has a usual mode', () => {
  assert.deepEqual([99.2e6, 438.775e6, 7.1e6, 6.07e6, 222.064e6, 121.5e6, 1090e6, 869.525e6].map(usualMode), ['wfm', 'nfm', 'lsb', 'am', 'dab', 'am', 'nfm', 'nfm']);
  assert.deepEqual([dataMode(7.074e6, 'ft8'), dataMode(518e3, 'navtex'), dataMode(144.8e6, 'aprs'), dataMode(7.02e6, 'cw'), dataMode(77.5e3, 'dcf77')], ['usb', 'usb', 'nfm', 'cw', 'am']);
});
test('digital broadcasts open in DRM', () => {
  assert.deepEqual(['Radio Romania DIGITAL', 'China Radio Int.DIGITAL', 'BBC'].map((s) => programMode(s)), ['drm', 'drm', 'am']);
  assert.equal(programMode('Shannon Volmet', '-EA'), 'usb');
});
test('links to a frequency', () => {
  assert.deepEqual(fromLink(linkTo(9570e3, 'sam')), { f: 9570e3, m: 'sam' });
  assert.deepEqual(fromLink('#/listen?f=98000000&m=nonsense'), { f: 98e6, m: undefined });
  for (const bad of ['#/listen', '#/listen?f=', '#/listen?f=abc', '#/listen?f=-5', '#/listen?f=1e99']) assert.equal(fromLink(bad), null, bad);
});
test('recordings are valid WAV files', async () => {
  const b = await wav([new Int16Array([1, 2]), new Int16Array([3, 4])], 2, 48000).arrayBuffer(), h = new DataView(b);
  assert.deepEqual([b.byteLength, h.getUint32(4, true), h.getUint16(22, true), h.getUint32(28, true), h.getUint32(40, true), h.getInt16(50, true)], [52, 44, 2, 192000, 8, 4]);
});

test('sea weather forecast: reads values, leaves out damaged ones', async () => {
  const { forecast, pieces, sections, seaName, strongest } = await import('../src/weather');
  const near = Date.UTC(2026, 11, 19, 22, 7), text = `WESTL.OSTYEZ-NORDOST (55.1N 12.7E) WT= 6 C
SO 0. 12Z: S 3 0.5 M
MO 21. 00Z: N # 0-2 # # # 0 M
DI 21. 12Z= SE 223 0.5 M
DO 22. 00Z: Y-SW 6-1 8 2.5 M
DO 22. 12Z0 SW-W 6-7 # 9 3.5 M
FR 23. 00Z: WH 5 1 M
WESTL.IRLAND (54.0N 13.9W) WT: 12 C
SO 20. 12Z: SW-W 4 4 M`;
  const [a, b] = forecast(text, near);
  assert.deepEqual([a.water, a.steps.length, seaName(a, 'de'), b.lon, b.steps[0].wave, b.steps[0].gusts], [6, 6, 'Westliche Ostsee, Nordost', -13.9, 4, null]);
  assert.deepEqual(a.steps.map((s) => new Date(s.time).toISOString().slice(8, 13)), ['20T12', '21T00', '21T12', '22T00', '22T12', '23T00']);
  assert.deepEqual([a.steps[1].from, a.steps[1].force, a.steps[1].wave], [0, [0, 2], 0]);
  assert.deepEqual([a.steps[2].from, a.steps[2].force, a.steps[2].wave], [135, null, 0.5], 'not guessed');
  assert.deepEqual([a.steps[3].wind, a.steps[3].force, a.steps[3].gusts], [null, null, null]);
  assert.deepEqual([a.steps[4].from, a.steps[4].force, a.steps[4].gusts, a.steps[4].wave], [247.5, [6, 7], [9, 9], 3.5]);
  assert.deepEqual([a.steps[5].wind, a.steps[5].force], ['W', [5, 5]]);
  assert.equal(strongest([a, b])!.force, 9);
  assert.deepEqual(forecast('GALE WARNING\nGERMAN BIGHT: WEST 8', near), []);
  assert.deepEqual(sections('SEEWETTERBERICHT\nDEUTSCHE BUCHT: SUEDWEST 5,\nZUNEHMEND 6.').map((s) => s.head), [null, 'DEUTSCHE BUCHT']);
  const e = (time: number, decoder = 'dwd-lf') => ({ time, decoder, freq: 1 });
  assert.deepEqual(pieces([e(900e3), e(800e3), e(700e3), e(100e3), e(90e3, 'navtex'), e(80e3, 'navtex')]).map((g) => g.length), [3, 1, 1, 1]);
});

test('weather balloons and the catalogue', async () => {
  const { phase } = await import('../src/format'), { places, way } = await import('../src/services');
  const s = (last: number, alt: number, top: number, climb: number | null) => phase({ last, alt, top, climb }, 1_000_000);
  assert.deepEqual([s(990_000, 5000, 5000, 5), s(990_000, 4950, 5000, 0.2), s(990_000, 20_000, 31_000, null), s(990_000, 900, 1000, -6), s(0, 900, 1000, 5)], ['up', 'up', 'down', 'down', 'gone']);
  const d = { frequencies: [] as number[], hunt: null, follow: null, parser: 'json', category: 'x' };
  assert.deepEqual([way({ ...d, frequencies: [1] }), way(d), way({ ...d, hunt: { ranges: [[400.05e6, 406e6]] } }), way({ ...d, follow: 'cw' }), way({ ...d, parser: 'none' })], [null, 'catAnywhere', 'catHunt', 'catFollow', 'catPlan']);
  assert.deepEqual(places({ frequencies: [1e6], hunt: { ranges: [[400.05e6, 406e6]] } }), [1e6, 404.5e6]);
});

test('weather reports are put together, the newest first, and a lost heading does not mix areas', async () => {
  const { bulletins, days, digest, peak, readable } = await import('../src/digest'), { forecast } = await import('../src/weather');
  const at = (h: number, m = 0) => Date.UTC(2026, 11, 21, h, m), dwd = (time: number, text: string) => ({ time, text, decoder: 'dwd-lf', freq: 147300 });
  const d = digest([
    dwd(at(1), '225\nFEBQ52 EDZW 210000\nWETTERLAGE:\nEIN STURMTIEF ZIEHT VON DEN FAEROEERN WEITER ZUR NORWEGISCHEN SEE UND SCHWAECHT SICH AB.\nVORHERSAGEN VON SO 20.12.2026 12 UTC:\nKIELER BUCHT (54.6N 10.5E) WT: 6 C\nMO 21. 12Z: SW 2-3 0 M\nDI 22. 00Z: S 6 8 2 M'),
    dwd(at(1, 2), 'DI 22. 12Z: S 5 1 M\n=\n233\nWODL45 EDZWH210300\nSTRONG WIND, GALE AND STORM WARNINGS FOR SEA AREAS:\nGERMAN BIGHT, WESTERN AND SOUTHERN BALTIC.\nGERMAN BIGHT:\nSOUTHWEST 7.\nWESTERN BALTIC:\nNO WARNING.\n'),
    dwd(at(0), 'KIELER BUCHT (54.6N 10.5E) WT: 6 C\nMO 21. 12Z: SW 9 4 M\nDI 22. 00Z: S 4 1 M\nDI 22. 12Z: S 4 1 M\nMI 23. 00Z: S 4 1=5 M'),
    dwd(at(4), 'VORHERSAGE FUER MONTAG:\nOSTSEEKUESTE:\nFLENSBURG BIS FEHMARN:\nWIND: SUEDLICHE WINDE\nUM 3.\nSICHT/WETTER: NEBELFELDER.\nOESTLICH FEHMARN BIS RUEGEN:\nWIND: SUEDLICHE WINDE UM 3.\nSICHT/WETTER: NEBELFELDER.\n239\nSXEN40 EDZW 210300\nWETTERMELDUNGEN VON MONTAG, DEM 21.12.2026 21.12.26 03:00 UTC.\nDEN HELDER WEST 1 DIESIG 8 GRAD 1003 HPA\nHELGOLAND -- -- NEBEL 6 GRAD 1002 HPA\nSKAGEN NORD 1 // 5 GRAD 1901 HPA\nLEUCHT.KIEL -- -- //K. A. K. A.'),
  ]);
  assert.equal(bulletins([dwd(at(1), 'A'), dwd(at(1, 3), 'B'), dwd(at(2), 'C')]).length, 2);
  assert.deepEqual(d.warnings!.list, [{ place: 'GERMAN BIGHT', text: 'SOUTHWEST 7.', none: false }, { place: 'WESTERN BALTIC', text: 'NO WARNING.', none: true }]);
  assert.deepEqual([d.seas.length, d.seas[0].region, d.seas[0].steps.map((s) => s.force), d.seas[0].steps[3].wave], [1, 'west', [[2, 3], [6, 6], [5, 5], [4, 4]], null]);
  assert.deepEqual([d.situation.length, d.situation[0].cut, d.coast!.day, d.coast!.list], [1, false, 'MONTAG', [{ group: 'OSTSEEKUESTE', places: ['FLENSBURG BIS FEHMARN', 'OESTLICH FEHMARN BIS RUEGEN'], wind: 'SUEDLICHE WINDE UM 3.', sky: 'NEBELFELDER.' }]]);
  assert.deepEqual(d.observed.map((o) => [o.place, o.wind, o.force, o.sky, o.temp, o.pressure, o.time]), [['DEN HELDER', 'WEST', 1, 'DIESIG', 8, 1003, at(3)], ['HELGOLAND', null, null, 'NEBEL', 6, 1002, at(3)], ['SKAGEN', 'NORD', 1, null, 5, null, at(3)]]);
  assert.deepEqual([peak(days(d.seas, 0))!.top.force, peak(days(d.seas, 0))!.wave], [[6, 6], 2]);
  assert.equal(readable('EIN STURMTIEF ZIEHT VON DEN FAEROEERN ZUR NORWEGISCHEN SEE. AKTUELLE WINDE SUEDDREHEND.'), 'Ein Sturmtief zieht von den Färöern zur Norwegischen See. Aktuelle Winde süddrehend.');
  assert.deepEqual(digest([]), { situation: [], coast: null, warnings: null, observed: [], seas: [], notices: [] });
  const steps = (t: string) => forecast(`KATTEGAT (57.0N 11.4E) WT: 6 C\n${t}`, at(1))[0].steps.map((s) => new Date(s.time).getUTCDate());
  assert.deepEqual(steps('MO 21. 12Z: SW 2-3 0 M\nI PMT M\nDO 24. 00Z: S 5 1 M\nDO 24. 12Z: W 4 0.5 M'), [21], 'heading lost, ahead');
  assert.deepEqual(steps('DO 24. 12Z: W 4 0.5 M\nMO 21. 12Z: S 5 1 M\nDI 22. 00Z: W 4 0.5 M'), [24], 'heading lost, back');
  assert.deepEqual(steps('MO 21. 12Z: S 5 1 M\nDI 29. 00Z: W 4 0.5 M\nDI 22. 12Z: W 4 0.5 M\nMI 23. 00Z: W 4 0.5 M'), [21, 22, 23], 'only the day is damaged');
});
test('neighbours share a button', () => {
  assert.deepEqual(together([136.975e6, 136.65e6, 136.7e6, 136.825e6], 1.536e6), [[136.65e6, 136.7e6, 136.825e6, 136.975e6]]);
  assert.deepEqual(together([5.508e6, 6.532e6, 6.535e6, 8.942e6], 1.536e6), [[5.508e6], [6.532e6, 6.535e6], [8.942e6]]);
  assert.deepEqual(together([131.1e6, 131.6e6], 0).length, 2);
});
test('short texts and moved entries', () => {
  assert.equal(brief('ONE\n  TWO'), 'ONE TWO');
  assert.equal(brief('alpha beta gamma', 12), 'alpha beta …');
  assert.deepEqual([moved([1, 2, 3], 0, 2), moved([1, 2, 3], 2, 0), moved([1, 2, 3], 1, 1)], [[2, 3, 1], [3, 1, 2], [1, 2, 3]]);
});
test('messages of one sender in a row are one entry', () => {
  const e = (id: number, source: string | null, data = {}) => ({ id, source, category: 'sonde', decoder: 'rs41', data });
  assert.deepEqual(inARow([e(5, 'A'), e(4, 'A'), e(3, 'B'), e(2, 'A'), e(1, null), e(0, null)]).map((v) => v.map((x) => x.id)), [[5, 4], [3], [2], [1], [0]]);
  assert.equal(inARow([e(2, 'A', { message: 'x' }), e(1, 'A', { message: 'y' })]).length, 2);
});
test('many messages of one kind leave the others alone', async () => {
  const { mixed, remember } = await import('../src/recent');
  let l: { id: number; category: string }[] = [{ id: 0, category: 'pager' }];
  for (let i = 1; i <= 500; i++) l = remember(l, { id: i, category: 'aircraft' });
  assert.deepEqual([l.length, l[0].id, l.at(-1)!.category], [151, 500, 'pager']);
  const m = mixed(l, 60, 15);
  assert.deepEqual([m.length, m[0].id, m[58].id, m[59].category], [60, 500, 442, 'pager']);
  assert.deepEqual(mixed(l.slice(0, 3), 60, 15).map((e) => e.id), [500, 499, 498]);
});

test('only the newest satellite picture lies on the map, in the past the one of that time', () => {
  const p = (recording: number, h: number, layers: any = { clouds: [[0, 0], [1, 1]] }) => ({ recording, name: '', time: h * 3600e3, layers });
  const v = [p(4, 60), p(3, 50, {}), p(2, 40), p(1, 30)];
  assert.deepEqual(newest(v, 'clouds', null)?.recording, 4);
  assert.deepEqual(newest(v, 'clouds', 45 * 3600e3)?.recording, 2);
  assert.deepEqual([newest(v, 'color', null), newest(v, 'clouds', 90 * 3600e3), newest(v, 'clouds', 20 * 3600e3)], [null, null, null]);
});
test('presets of additional receivers reach their channels, away from the middle', () => {
  const of: Record<string, [number[], number]> = { meshtastic: [[869.525e6], 150e3], meshcore: [[869.618e6], 45e3], reticulum: [[869.462e6], 65e3], aprs: [[144.8e6, 145.825e6], 8e3] };
  for (const p of NETWORKS) for (const d of p.decoders) for (const f of of[d][0]) {
    assert.ok(inside({ frequencies: [f], input: { low: -of[d][1], high: of[d][1] } }, p.center, p.rate * 0.85), d);
    assert.ok(Math.abs(f - p.center) > of[d][1], d);
  }
});

test('pressure systems are placed where the report names a region', () => {
  const v = pressures('EIN HOCH 1044 UEBER KASACHSTAN MIT KEIL ZUR UKRAINE SCHWAECHT SICH AB. EIN STURMTIEF 978 UEBER DER ZENTRALEN\nNORWEGISCHEN SEE ZIEHT UNTER VERTIEFUNG ZUR BARENTSSEE. EIN TEILTIEF 979 BILDET SICH AM VORMITTAG DICHT SUEDOESTLICH VON ISLAND UND ZIEHT IN RICHTUNG MITTELNORWEGEN. EIN KEIL DES AZORENHOCHS 1041 ERSTRECKT SICH ZU DEN ALPEN. EIN HOCH 141 UEBER POLEN. TIEF 990 UEBER DER IYMWNXER SEE.');
  assert.deepEqual(v.map((p) => [p.high, p.value]), [[true, 1044], [false, 978], [false, 979], [true, 1041]], 'neither damaged values nor damaged places');
  assert.deepEqual([v[0].to, v[1].at, v[1].to], [null, [67, 2], [74, 38]]);
  assert.ok(v[2].at[0] < 65 && v[2].at[1] > -18.5, 'south-east of Iceland');
  assert.ok(v[2].to && v[2].to[1] > 5);
  assert.deepEqual(v[3].at, [38.5, -28]);
  const north = locate('NOERDLICH DER FAEROEER-INSELN')!;
  assert.ok(north[0] > 63 && Math.abs(north[1] + 7) < 0.1);
  assert.equal(locate('ZWISCHEN ISLAND UND SCHOTTLAND'), null);
});
test('stations and coasts are found in spite of one damaged character', () => {
  assert.deepEqual([stationAt('CUXHAVEN'), stationAt('CUXHXVEN')], [stationAt('CUXHAVEN'), stationAt('CUXHAVEN')]);
  assert.ok(stationAt('CUXHAVEN') && coastAt('SEEGEBIET HELGOLAND') && !stationAt('HXL') && !stationAt('NOWHERE'));
  assert.deepEqual([strongestIn('SW TO W 7 SOON'), strongestIn('SUEDWEST 6, DABEI BOEEN VON 8 BEAUFORT.'), strongestIn('NO WARNING.')], [7, 8, 0]);
  const s: any = { steps: [{ time: 12 * 3600e3, from: 90, force: [4, 5] }, { time: 24 * 3600e3, from: 180, force: null }] };
  assert.deepEqual([stepAt(s, 13 * 3600e3)?.from, stepAt(s, 20 * 3600e3)?.from, stepAt(s, 31 * 3600e3)], [90, 180, null]);
});

const spectrum = await import('../src/spectrum');
test('spectrum: every block is complete and inside the scale', () => {
  const { BLOCKS: all, LANES, LOWEST, HIGHEST } = spectrum;
  for (const b of all) {
    const id = `${b.lane} ${b.name.en} ${b.from}`;
    assert.ok(b.from >= LOWEST && b.from < b.to && b.to <= HIGHEST, id);
    assert.ok(LANES.includes(b.lane) && b.name.en && b.name.de, id);
    b.pieces.forEach((p, i) => assert.ok(p.from < p.to && p.from >= b.from && p.to <= b.to && (!i || p.from === b.pieces[i - 1].to), `${id}: ${p.name.en} ${p.from}`));
    if (b.pieces.length) assert.deepEqual([b.pieces[0].from, b.pieces.at(-1)!.to], [b.from, b.to], id);
    for (const s of b.spots) assert.ok(s.freq >= b.from && s.freq <= b.to, `${id}: ${s.name.en}`);
    // What is not meant for the public can only be looked at.
    if (b.lane === 'authority' || b.lane === 'mobile' || b.lane === 'business') assert.ok(!b.mode && b.spots.every((s) => !s.mode), id);
  }
});
test('spectrum: the amateur bands are those of the tuner', () => {
  const ham = spectrum.BLOCKS.filter((b) => b.lane === 'amateur');
  for (const b of BANDS.filter((x) => x.group === 'amateur')) assert.ok(ham.some((h) => h.from <= b.from && h.to >= b.to), b.name.en);
  const forty = ham.find((b) => b.name.en === '40 m')!;
  assert.deepEqual([forty.pieces[0].use, forty.pieces[0].to, forty.pieces.at(-1)!.use], ['cw', 7.04e6, 'voice']);
});
test('spectrum: the networks own as much as the regulator lists', () => {
  const sum = (net: string, a: number, b: number) => spectrum.BLOCKS.filter((x) => x.lane === 'mobile').flatMap((x) => x.pieces).filter((p) => p.name.en === net && p.from >= a * 1e6 && p.to <= b * 1e6).reduce((n, p) => n + (p.to - p.from) / 1e6, 0);
  // Telekom, Vodafone, O2, 1&1 in MHz; pairs count twice.
  const list: [number, number, number[]][] = [[703, 788, [20, 20, 20, 0]], [791, 862, [20, 20, 20, 0]], [880, 960, [30, 20, 20, 0]], [1452, 1492, [20, 20, 0, 0]], [1710, 1880, [60, 50, 40, 0]], [1920, 2170, [40, 40, 20, 20]], [2500, 2690, [40, 40, 40, 0]], [3400, 3700, [90, 90, 70, 50]]];
  for (const [a, b, mhz] of list) assert.deepEqual(['Telekom', 'Vodafone', 'O2', '1&1'].map((n) => sum(n, a, b)), mhz, `${a}`);
  assert.deepEqual([within(796), within(837)], [['O2', '↓'], ['O2', '↑']], 'the masts have the lower half at 800 MHz');
  function within(mhz: number) { const b = spectrum.within(mhz * 1e6).find((x) => x.lane === 'mobile')!; return [b.pieces.find((p) => mhz * 1e6 < p.to)!.name.en, b.name.en.slice(-1)]; }
});
test('spectrum: the scale', () => {
  const { ALL, around, freqIn, place, ticks, zoomed, LOWEST, HIGHEST } = spectrum;
  const near = (a: number, b: number) => assert.ok(Math.abs(a / b - 1) < 1e-6, `${a} ${b}`);
  near(freqIn(ALL, place(ALL, 7.1e6)), 7.1e6);
  const z = zoomed(ALL, 0.1, place(ALL, 100e6));
  near(freqIn(z, place(ALL, 100e6)), 100e6);
  assert.deepEqual(zoomed(ALL, 5), zoomed(ALL, 1, 0.5, 9), 'never beyond the ends');
  near(zoomed(ALL, 5).from, LOWEST); near(zoomed(ALL, 5).to, HIGHEST);
  const w = around(7e6, 7.2e6);
  assert.ok(w.from < 7e6 && w.to > 7.2e6 && w.to < 7.4e6);
  assert.ok(ticks(w, 360).includes(7.1e6) && ticks(w, 360).length < 8 && ticks(ALL, 360).length <= 6 && ticks(ALL, 1200).length >= 8);
  assert.deepEqual([freqRange(7e6, 7.2e6), freqRange(5e5, 1.6e6), freqRange(1e12, 3e12)], ['7 – 7.2 MHz', '500 kHz – 1.6 MHz', '1 – 3 THz']);
  assert.deepEqual([spectrum.named('40 m', 'de').length, spectrum.named('70cm', 'en')[0].from], [1, 430e6]);
  assert.ok(spectrum.named('telekom', 'de').length > 8 && spectrum.named('polizei', 'de').every((b) => b.lane === 'authority'));
});

test('explanations: every decoder has one, every exam question exists', async () => {
  const { KNOWLEDGE, entryFor } = await import('../src/knowledge'), { USE_ENTRY } = await import('../src/explain');
  const { readdirSync, readFileSync } = await import('node:fs');
  const exam = Object.assign({}, ...['N', 'E', 'A'].map((l) => JSON.parse(readFileSync(`src/course/q-${l}.json`, 'utf8')))) as Record<string, unknown>;
  const decoders = readdirSync('../plugins').filter((f) => f.endsWith('.toml')).map((f) => /^id = "(.+)"/m.exec(readFileSync(`../plugins/${f}`, 'utf8'))![1]);
  assert.ok(decoders.length > 50);
  assert.deepEqual(decoders.filter((d) => !entryFor(d)), []);
  assert.deepEqual(KNOWLEDGE.flatMap((k) => k.ids).filter((i) => !decoders.includes(i)), []);
  const used = KNOWLEDGE.flatMap((k) => k.exam);
  assert.deepEqual(used.filter((n) => !exam[n]), []);
  assert.equal(new Set(KNOWLEDGE.map((k) => k.id)).size, KNOWLEDGE.length);
  for (const k of KNOWLEDGE) for (const v of [k.name, k.what, k.sense, k.how]) assert.ok(v.en && v.de, k.id);
  assert.deepEqual([...Object.values(USE_ENTRY), ...['fmradio', 'dab', 'swl', 'repeater', 'beacons', 'everybody']].filter((i) => !entryFor(i)), []);
});

/** Just enough of a browser for modules that listen to it when they are loaded. */
function pretend() {
  const g = globalThis as Record<string, any>, none = () => undefined;
  g.document ??= {}; g.document.addEventListener ??= none; g.addEventListener ??= none; g.localStorage ??= { getItem: () => null, setItem: none, removeItem: none }; g.location ??= { hash: '', protocol: 'http:', host: '' };
}

test('course: every question is explained in exactly one step', async () => {
  pretend();
  const { existsSync, readFileSync } = await import('node:fs');
  const { COURSE_N } = await import('../src/course/lessons'), { COURSE_E } = await import('../src/course/lessons-e'), { COURSE_A } = await import('../src/course/lessons-a'), { SHEET_FILES, aidFor } = await import('../src/course/aids');
  type Q = { t: string; a: string[]; p?: string; ap?: string[] };
  const all = Object.fromEntries(['N', 'E', 'A'].map((l) => [l, JSON.parse(readFileSync(`src/course/q-${l}.json`, 'utf8')) as Record<string, Q>]));
  assert.deepEqual(Object.values(all).map((x) => Object.keys(x).length), [570, 459, 715]);
  const courses = { N: COURSE_N, E: COURSE_E, A: COURSE_A }, lessons = Object.values(courses).flat().flatMap((c) => c.lessons), steps = lessons.flatMap((l) => l.steps);
  for (const [k, v] of Object.entries(courses)) assert.deepEqual(v.flatMap((c) => c.lessons.flatMap((l) => l.steps.flatMap((s) => s.q?.split(' ') ?? []))).sort(), Object.keys(all[k]).sort(), k);
  assert.equal(new Set(lessons.map((l) => l.id)).size, lessons.length);
  const tasks = steps.flatMap((s) => (s.x ? [s.x.id] : [])); assert.equal(new Set(tasks).size, tasks.length);
  const text = ['', '-e', '-a'].map((x) => readFileSync(`src/course/lessons${x}.tsx`, 'utf8')).join('');
  for (const [, f] of text.matchAll(/\['([A-Z]{2}\d{3}_[a-dq])', '/g)) assert.ok(existsSync(`public/exam/${f}.svg`), f);
  for (const [n, q] of Object.values(all).flatMap(Object.entries) as [string, Q][]) {
    assert.ok(q.t && q.a.length === 4 && (q.ap || q.a.every(Boolean)), n);
    for (const f of [q.p, ...(q.ap ?? [])]) assert.ok(!f || existsSync(`public/exam/${f}.svg`), `${n} ${f}`);
    const s = aidFor(n, q.t); assert.ok(!s || SHEET_FILES.includes(s), `${n} ${s}`);
  }
  assert.deepEqual(['NG401', 'NC107', 'VD724', 'BD105', 'BC205', 'BC206', 'NB302'].map((n) => aidFor(n, all.N[n].t)), ['formeln-5', 'formeln-1', 'afuv-2', 'rufzeichen-2', 'bandplan-2m', 'bandplan-70cm', 'formeln-7']);
  for (const f of SHEET_FILES) assert.ok(existsSync(`public/aids/${f}.webp`), f);
});

test('course: what somebody knows grows only over days', async () => {
  pretend();
  const { next, standing, merge, imported } = await import('../src/course/progress'), day = 86400e3;
  const a = next(undefined, true, 0)!; assert.deepEqual([a[0], standing(a)], [1, 'fresh']);
  assert.equal(next(a, true, 3600e3), null, 'right again at once proves nothing');
  const b = next(a, true, day)!; assert.deepEqual([b[0], standing(b)], [2, 'solid']); assert.ok(b[1] > 3 * day);
  const c = next(b, false, 2 * day)!; assert.deepEqual([c[0], c[2], standing(c)], [0, 1, 'shaky']);
  assert.deepEqual(merge({ x: [[1], 5], y: [[1], 5] }, { x: [[2], 4], y: [[2], 6] }), { x: [[1], 5], y: [[2], 6] });
  const old = imported(['NA101', 'NA102', '?'], { NA101: [[3, 9, 1], 7] }, 50); assert.deepEqual(old, { NA102: [[1, 50, 0], 1] });
  assert.deepEqual(merge(old, { NA102: [[0, 9, 2], 8] }).NA102, [[0, 9, 2], 8], 'a real answer wins over the earlier version');
});

test('course: the calculator and the models give the official numbers', async () => {
  pretend();
  const { calculate, show } = await import('../src/course/calc');
  for (const [s, v] of [['300÷145,5', 2.0618557], ['2+3×4', 14], ['√(16)+2²', 8], ['−3²', -9], ['10^(3÷10)', 1.9952623], ['10×log(2)', 3.0103], ['2π', 6.2831853], ['1÷(1÷100+1÷100)', 50], ['13,8×1,5', 20.7], ['2^3^2', 512], ['5E3×2', 1e4], ['sin(30)', 0.5]] as const) assert.ok(Math.abs(calculate(s) - v) < 1e-5, `${s} = ${calculate(s)}`);
  assert.ok(Number.isNaN(calculate('2+')) && Number.isNaN(calculate('alert(1)'))); assert.equal(calculate('Ans×2', 21), 42);
  assert.deepEqual([show(20.7), show(4.7e-9), show(NaN)], ['20,7', '4,7E−9', 'Fehler']);
  const w = await import('../src/course/widgets');
  assert.deepEqual([w.spell('DN9RO/p'), w.spell('IG9/DL4HR')], ['Delta November 9 Romeo Oscar Stroke portable', 'India Golf 9 Stroke Delta Lima 4 Hotel Romeo']);
  assert.equal(w.ringValue(4, 7, 2), 4700); assert.equal(w.reflected(3), 0.25); assert.equal(w.si(0.0875, 'A'), '87,5 mA');
  const am = w.lines('am', [500, 2200], 100).map((x) => x[0]), usb = w.lines('usb', [500, 2200], 100).map((x) => x[0]), fm = w.lines('fm', [500, 1200, 2200], 80).map((x) => x[0]);
  assert.deepEqual([Math.min(...am), Math.max(...am)], [-2200, 2200]); assert.ok(Math.min(...usb) > 0); assert.ok(Math.max(...fm) - Math.min(...fm) > 5000);
  assert.deepEqual(['DN9ABC', 'DO5XY', 'DL0ABC/p', 'DB0XYZ', 'DA5ABC', 'DP0GVN', 'DF0AB'].map((c) => w.readCall(c)!.kind), ['personengebunden, Klasse N', 'personengebunden, Klasse E', 'Klubstation, Klasse A', 'Relaisfunkstelle oder Funkbake, Klasse A', 'besondere experimentelle Studien, Klasse A', 'exterritorialer Standort, Klasse A', 'Klubstation, Klasse A']);
  assert.deepEqual(['HB9TT', '4X1AB', 'OE3WVU', 'DS1ABC', 'F5KLM', 'K8PYD'].map((c) => w.readCall(c)!.country), ['Schweiz', 'Israel', 'Österreich', 'Südkorea', 'Frankreich', 'USA']);
});

test('course: the spoken call is moved and mirrored like in a receiver', async () => {
  const { readFileSync } = await import('node:fs'), { RATE, SIZE, received, samples, spectrum } = await import('../src/course/voice');
  const tone = (f: number) => Float32Array.from({ length: SIZE }, (_, i) => Math.sin((2 * Math.PI * f * i) / RATE));
  const loudest = (v: ArrayLike<number>) => { const s = spectrum(v); let best = 0, at = 0; for (let k = 1; k < SIZE / 2; k++) { const p = s.re[k] ** 2 + s.im[k] ** 2; if (p > best) { best = p; at = k; } } return Math.round((at * RATE) / SIZE); };
  const s = spectrum(tone(1000)); assert.deepEqual([received(s, 0, false), received(s, 200, false), received(s, 0, true), received(s, -950, false)].map((v) => Math.max(...v) > 0.5 ? loudest(v) : 0), [1000, 1200, 2000, 0]);
  const file = readFileSync('public/sound/cq.wav'), voice = samples(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
  assert.ok(voice.length > 5 * RATE && voice.length <= SIZE);
  const back = received(spectrum(voice), 0, false); let a = 0, b = 0, c = 0; for (let i = 0; i < voice.length; i++) { a += voice[i] * back[i]; b += voice[i] ** 2; c += back[i] ** 2; } assert.ok(a / Math.sqrt(b * c) > 0.97, 'rightly tuned it is the same voice');
});

test('course: the laboratory gives the official numbers', async () => {
  pretend();
  const l = await import('../src/course/lab'), near = (a: number, b: number, k = 0.02) => assert.ok(Math.abs(a - b) <= Math.abs(b) * k, `${a} ${b}`);
  near(l.total('davor', [1, 2, 2]), 2); near(l.total('daneben', [0.5, 1.5, 2]), 1); near(l.total('parallel', [5.1, 5.1, 5.1]), 1.7);
  near(l.total('daneben', [10, 10, 5], true), 10); near(l.total('davor', [8, 4, 4], true), 4); near(l.total('parallel', [100, 150, 50], true), 300); near(l.total('reihe', [100, 200, 200], true), 50);
  near(l.resonant(1, 100), 15.92); assert.ok(l.passes('tief', 7, 30) > 0.99 && l.passes('tief', 60, 30) < 0.02 && l.passes('hoch', 7, 30) < 0.01 && l.passes('band', 14, 14) === 1 && l.passes('sperr', 14, 14) === 0);
  near(l.pattern('dipol', 0), 1); assert.ok(l.pattern('dipol', Math.PI / 2) < 0.01 && l.pattern('yagi', Math.PI) < 0.3);
  assert.deepEqual(['1.234,5', '0,042', '2061', '1.500', '−3', '3.5'].map(l.numberOf), [1234.5, 0.042, 2061, 1500, -3, 3.5]);
  for (const make of Object.values(l.drills)) for (let i = 0; i < 40; i++) { const x = make(); assert.ok(Number.isFinite(x.right) && x.right !== 0 && !/NaN|undefined/.test(x.ask + x.how), x.ask); }
});

test('course: the models for class A give the official numbers', async () => {
  pretend();
  const a = await import('../src/course/lab-a'), near = (x: number, y: number, k = 0.02) => assert.ok(Math.abs(x - y) <= Math.abs(y) * k, `${x} ${y}`);
  near(a.xc(100e6, 10e-12), 159); near(a.xc(435e6, 100e-12), 3.7); near(a.xl(100e6, 3e-6), 1885);
  near(Math.hypot(100, a.xc(1e6, 1e-9)), 188); near(Math.hypot(100, a.xl(1e6, 100e-6)), 636);
  near(a.seen(60, 120, 0.25), 240); near(a.seen(240, 380, 0.25), 601); near(a.seen(70, 300, 0.5), 70); assert.ok(a.seen(0.01, 50, 0.25) > 1e5 && a.seen(1e6, 50, 0.25) < 0.01);
  assert.deepEqual([a.quantise(0.3, 4, 2), a.quantise(1.5, 4, 2), a.quantise(1.5, 12, 1)], [0.25, 1.5, 1 - 2 / 4096]);
  for (const make of Object.values(a.drillsA)) for (let i = 0; i < 60; i++) { const x = make(); assert.ok(Number.isFinite(x.right) && !/NaN|undefined/.test(x.ask + x.how), x.ask); }
});

test('mesh paths: stations without a place leave a gap, and chains stay whole', async () => {
  pretend();
  const { legs, main } = await import('../src/ways');
  assert.deepEqual(legs(3, [null, 1, 0]), [{ from: 3, to: 1, gap: true }, { from: 1, to: 0, gap: false }, { from: 0, to: -1, gap: false }]);
  assert.deepEqual(legs(2, []), [{ from: 2, to: -1, gap: false }]);
  const s = (count: number) => ({ mark: 'a', count, share: 0, ways: [{ way: [], count }], from: [] });
  assert.equal(main([s(9), s(3), s(2)]).length, 2); assert.equal(main(Array.from({ length: 99 }, () => s(5))).length, 40);
});

test('rain radar: the last measured picture, and nothing older than what is kept', async () => {
  const { measured, rainUrl } = await import('../src/rain');
  const at = (s: string) => Date.parse(`2026-12-28T${s}Z`), now = at('12:07:30');
  assert.equal(measured(now, null), at('12:00:00'));
  assert.equal(measured(now, at('09:13:00')), at('09:10:00'));
  assert.equal(measured(now, now - 80 * 3600e3), null);
  assert.equal(new URL(rainUrl(at('12:00:00'))).searchParams.get('time'), '2026-12-28T12:00:00.000Z');
});

test('live log: one line for every sender, the newest first, messages apart', async () => {
  const { gather } = await import('../src/recent');
  const e = (id: number, time: number, source: string | null, category = 'aprs', data: any = null) => ({ id, time, source, category, decoder: 'x', data });
  const v = gather([e(5, 50, 'A'), e(4, 40, 'B', 'mesh', { message: true }), e(3, 30, 'B', 'mesh', { message: true }), e(2, 60, null), e(1, 10, 'A'), e(0, 90, 'C', 'aircraft')], (x) => x.category !== 'aircraft', 3);
  assert.deepEqual(v.map((x) => [x.e.id, x.count]), [[2, 1], [5, 2], [4, 1]]);
});

test('live log: network and name do not stand there twice', async () => {
  const { without } = await import('../src/format');
  assert.deepEqual([without('ost2', 'Meshtastic ost2: 108 m'), without('R2-D2', '[#bot] R2-D2: Beep'), without('Meshtastic ce0c', 'Meshtastic Meshtastic ce0c: Sensor'), without('!49b6', 'Meshtastic !49b6'), without(null, 'MeshCore channel c3: x')],
    ['108 m', '[#bot] Beep', 'Sensor', '', 'MeshCore channel c3: x']);
});

test('course: the instruments measure what is there', async () => {
  const { smeter, period } = await import('../src/course/measure');
  assert.equal(smeter(-100, -100), 3); assert.equal(smeter(-94, -100), 4); assert.equal(smeter(-64, -100), 9);
  assert.ok(Math.abs(smeter(-44, -100) - 11) < 1e-9, 'S9 + 20 dB'); assert.equal(smeter(-130, -100), 1);
  const tone = (f: number, more = 0) => Float32Array.from({ length: 8192 }, (_, i) => Math.sin((2 * Math.PI * f * i) / 48000) + more * Math.sin((2 * Math.PI * 3 * f * i) / 48000));
  for (const f of [300, 700, 2000]) assert.ok(Math.abs(1 / period(tone(f), 48000)! - f) < f * 0.002, String(f));
  assert.ok(Math.abs(1 / period(tone(500, 0.36), 48000)! - 500) < 1);
  let seed = 1; const noise = Float32Array.from({ length: 8192 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5);
  assert.equal(period(noise, 48000), null); assert.equal(period(new Float32Array(8192), 48000), null);
});

test('range: skip, daylight and distances are plausible', async () => {
  const { airOf, fits, far, go, horizon, middle, mufAt, reach, sondeTime, sunAt, window_ } = await import('../src/reach');
  const at = (t: string, fof2: number, muf: number) => { const now = Date.parse(t), sun = sunAt(now, 51, 10); return { sun, a: airOf({ time: now, sun: { solarflux: '105', sunspots: '86', kindex: '3' }, sondes: [{ name: 'X, Y', km: 200, fof2, muf, foes: null, time: t.replace('Z', '') }] }, now, sun) }; };
  assert.equal(sondeTime('2026-12-29T19:00:00'), Date.parse('2026-12-29T19:00:00Z'));
  assert.ok(Math.abs(sunAt(Date.parse('2026-06-21T12:00:00Z'), 23.44, 0) - 1) < 0.001 && Math.abs(sunAt(Date.parse('2026-12-21T12:00:00Z'), 51, 0) - Math.cos((74.44 * Math.PI) / 180)) < 0.01);
  const eve = at('2026-12-29T19:00:00Z', 2.7, 9), noon = at('2026-12-29T11:20:00Z', 7.5, 26), summer = at('2026-06-21T11:20:00Z', 6.5, 19);
  for (let d = 0; d < 3900; d += 50) assert.ok(mufAt(eve.a, d + 50) > mufAt(eve.a, d) - 0.02, `rises at ${d}`);
  assert.ok(Math.abs(mufAt(eve.a, 3000) - 9) < 0.2);
  const r = (x: typeof eve, f: number) => reach(x.a, f, x.sun);
  assert.equal(r(eve, 14.2).state, 'closed'); assert.ok(r(eve, 7.1).skip! > 1000 && r(eve, 7.1).far! > 3000); assert.ok(r(eve, 3.65).skip! < 600);
  assert.equal(r(noon, 7.1).skip, 0, 'no dead zone at noon, and still a range'); assert.ok(r(noon, 7.1).far! > 2000);
  assert.ok(r(noon, 3.65).far! < 1800 && r(summer, 3.65).far! < r(noon, 3.65).far!, 'daylight shortens the low bands'); assert.equal(r(summer, 1.85).state, 'damped');
  assert.deepEqual([fits(eve.a, 7.1, 40, eve.sun), fits(eve.a, 7.1, 500, eve.sun), fits(eve.a, 7.1, 2500, eve.sun), fits(eve.a, 21.2, 2500, eve.sun)], ['ground', 'dead', 'good', 'closed']);
  const w = window_(noon.a, 1000, noon.sun)!; assert.ok(w.low > 1.5 && w.low < w.best && w.best < w.high && w.high < 16);
  // Old values are not passed off as measured.
  const old = airOf({ time: 0, sun: {}, sondes: [{ name: 'X', km: 1, fof2: 9, muf: 30, foes: null, time: '2026-12-29T10:00:00' }] }, Date.parse('2026-12-29T19:00:00Z'), -0.5); assert.equal(old.at, null); assert.ok(old.fof2 < 4);
  assert.equal(airOf(null, 0, 1).at, null);
  const to = go(51, 7, 3000, 200); assert.ok(Math.abs(far([51, 7], to) - 3000) < 1); assert.ok(Math.abs(far([51, 7], middle([51, 7], to)) - 1500) < 1); assert.ok(go(70, 20, 3500, 0)[0] <= 84);
  assert.ok(Math.abs(horizon(15, 10_000) - 428) < 1);
});

test('temperatures of the weather stations of amateurs', async () => {
  const { airs, reported, warmth } = await import('../src/airs');
  assert.deepEqual(['N0A: 118/002g004t050r000', 'N0A: 118/002g004t-04h78', 'N0A: .../...g...t...', 'hot tea at t050'].map((t) => { const v = reported(t); return v === null ? null : Math.round(v); }), [10, -20, null, null]);
  airs.value = new Map([['N0A', { source: 'N0A', lat: 51, lon: 7, time: 1000, temp: 8.9 }]]);
  const at = (time: number, text: string, source = 'N0A') => warmth({ category: 'aprs', source, time, text });
  assert.deepEqual([at(900, '1/002g004t050'), at(2000, '118/002g004t050'), at(2000, '118/002g004t120'), at(2000, '118/002g004t050', 'N0B')], [9, 10, 9, null]);
  airs.value = new Map();
});

test('tasks name frequencies on which something was heard', async () => {
  const { morse, visible } = await import('../src/course/spots');
  const at = (freq: number, time: number, source: string | null = null) => ({ freq, time, source });
  assert.deepEqual(morse([at(7012000, 5), at(7020600, 9), at(7020600, 8, 'N0CALL'), at(7012100, 3, 'N0DX'), at(3530000, 1)] as never, 2).map((p) => [p.f, p.name, p.time]), [[7020600, 'N0CALL', 9], [7012000, 'N0DX', 5]]);
  const s = (low: number, width: number, snr: number, more = {}) => ({ id: low, active: true, low, high: low + width, peak: low + width / 2, center: low + width / 2, snr, since: 0, last: 0, ...more });
  const list = [s(7.1e6, 2500, 12), s(7.15e6, 2400, 25), s(7.16e6, 2400, 30, { active: false }), s(7.17e6, 2400, 30, { noise: true }), s(7.01e6, 100, 20), s(6.07e6, 9000, 50)];
  assert.deepEqual(visible(list, 'ham40').map((p) => [p.f, p.m]), [[7152600, 'lsb'], [7102700, 'lsb']]);
  assert.deepEqual([visible(list, 'cw').map((p) => p.m), visible(list, 'broadcast')], [['cw'], []]);
});

test('settings of the receiver: what was changed, and where to keep it', async () => {
  const { changes, stored, targets } = await import('../src/preset');
  const now = { center: 4e8, rate: 5e6, antenna: 'B', agc: false, gains: [['IFGR', 20], ['RFGR', 3]] as [string, number][], options: [['rfnotch_ctrl', 'true']] as [string, string][] };
  const then = { rate: 5e6, antenna: 'A', agc: false, gains: [['IFGR', 25], ['RFGR', 3]] as [string, number][], options: [['rfnotch_ctrl', 'true'], ['other', 'false']] as [string, string][] };
  assert.deepEqual(changes(now, then).map((c) => c.what + c.name), ['antenna', 'gainIFGR']);
  assert.deepEqual(changes({ ...now, agc: true }, { agc: true, gains: [['IFGR', 25], ['RFGR', 1]] }).map((c) => c.name), ['RFGR'], 'automatic gain moves its own stage');
  assert.deepEqual(changes(now, {}), []);
  const d = (id: string, frequencies: number[], hunt: [number, number][] | null = null, more = {}) => ({ id, name: id, available: true, enabled: true, frequencies, input: { low: -12e3, high: 12e3 }, hunt: hunt && { ranges: hunt }, ...more }) as never;
  const list = [d('rs41', [402.7e6, 405.3e6, 145e6]), d('sonde', [], [[400.05e6, 406e6]]), d('aprs', [144.8e6]), d('off', [], [[400e6, 406e6]], { enabled: false })];
  const active = [{ decoder: 'rs41', freq: 405.3e6, low: 405.288e6, high: 405.312e6 }] as never;
  const rules = [{ name: '', from: 400e6, to: 406.1e6 }, { name: 'narrow', from: 405.29e6, to: 405.31e6 }];
  const v = targets(405.3e6, [-6e3, 6e3], 401.2e6, 406.2e6, { name: 'UHF', from: 400e6, to: 406.1e6 }, { tuning: {}, rules }, list, active, String);
  assert.deepEqual(v.map((x) => x.key), ['channel', 'd-rs41', 'd-sonde', 'r-400000000-406100000', 'own'], 'a band with a rule of its own is not named twice');
  assert.deepEqual([v[0].ranges, v[1].ranges], [[[405.291e6, 405.309e6]], [[402.688e6, 402.712e6], [405.288e6, 405.312e6]]], 'only what is received at the moment');
  const old = [{ name: 'Mine', from: 400e6, to: 406.1e6, tuning: { agc: true } }, { name: '', from: 1e6, to: 2e6, tuning: {} }];
  const r = stored(old, [[400e6, 406.1e6], [7e6, 8e6]], 'New', now);
  assert.deepEqual(r.map((x) => [x.name, x.from]), [['', 1e6], ['New', 7e6], ['Mine', 400e6]]);
  assert.deepEqual([r[2].tuning.antenna, 'center' in r[2].tuning], ['B', false]);
});
test('the search for everything', async () => {
  const { ALIASES, fold, heardAt, inBand, score, services, targets, tunable } = await import('../src/matching');
  const d = (id: string, name: string, frequencies: number[], cls = 'amateur', category = 'spot') => ({ id, name, category, class: cls, frequencies, hunt: null });
  const js8 = d('js8', 'JS8', [3578000, 7078000, 14078000]), ft8 = d('ft8', 'FT8', [7074000, 14074000]), ft4 = d('ft4', 'FT4', [7047500]), dv = d('dv', 'DMR, D-Star, YSF, NXDN', [], 'amateur', 'voice');
  const list = [ft4, ft8, js8, dv, d('psk31', 'PSK31', [], 'amateur', 'other')], what = (x: { id: string }) => (x.id === 'js8' ? 'Uses the technique of FT8' : '');
  const ids = (q: string, of = list) => services(q, of, (x) => x.name, what).map((x) => x.item.id);
  for (const q of ['JS8C', 'js8', 'js8 call', 'JS8Call', 'JS-8']) assert.equal(ids(q)[0], 'js8', q);
  assert.equal(services('JS8C', list, (x) => x.name, what)[0].also, 'JS8Call');
  assert.deepEqual(ids('FT8'), ['ft8', 'js8'], 'the name before a mention');
  assert.deepEqual(services('ft8 40m', list, (x) => x.name, what)[0].at, [7074000]);
  assert.deepEqual(ids('40 m').sort(), ['ft4', 'ft8', 'js8', 'psk31'], 'a band lists what is sent there');
  assert.equal(ids('dstar')[0], 'dv');
  assert.equal(services('DMR', list, (x) => x.name, what)[0].also, '', 'what the name says already is not repeated');
  const r = { freq_min: 1e3, freq_max: 2e9 };
  assert.deepEqual([tunable(2320.2e6, r), tunable(7.1e6, r), tunable(5e9, { freq_min: 0, freq_max: 0 }), tunable(5e9)], [false, true, true, true]);
  // The server does not name a hidden service, and its other names must not give it away.
  assert.deepEqual([ids('pocsag'), ids('funkruf')], [[], []]);
  assert.deepEqual(ids('pocsag', [...list, d('pager', 'Pager', [466075000], 'other', 'pager')]), ['pager']);
  assert.deepEqual([inBand('40 m'), inBand('FT8 70cm'), inBand('5 m'), inBand('145,5')], [{ rest: '', band: '40 m' }, { rest: 'FT8', band: '70 cm' }, { rest: '5 m', band: '' }, { rest: '145,5', band: '' }]);
  assert.deepEqual([score('x', ['Fax']), score('', ['a']), score('ax', ['Fax']), score('!', ['a'])], [null, null, null, null], 'single letters are not looked for inside of words');
  assert.equal(fold('Größe D-Star'), 'grossedstar');
  assert.ok(heardAt(list[4]).includes(14070000), 'a mode without places of its own has the usual ones');
  assert.deepEqual([targets(js8)[0], targets({ id: 'meshcore', category: 'mesh' })[0], targets({ id: 'rs41', category: 'sonde' })[0]], ['messages', 'chat', 'sondes']);
  const have = (await import('node:fs')).readdirSync('../plugins').map((x) => x.replace('.toml', ''));
  for (const id of Object.keys(ALIASES)) assert.ok(have.includes(id), `there is no decoder ${id}`);
});
