// More models for class A: impedance, amplifiers, spectra, symbols, sampling and lines. Everything shown is calculated.
import { useState } from 'preact/hooks';
import { Try, type Exercise } from './lab';
import { Box, curve, de, Pick, Plot, si, Slider } from './widgets';

const any = <T,>(v: readonly T[]): T => v[Math.floor(Math.random() * v.length)];
const num = (v: number, n = 4) => Number(v.toPrecision(n)).toLocaleString('de', { maximumFractionDigits: 9 });
export const xc = (f: number, c: number) => 1 / (2 * Math.PI * f * c), xl = (f: number, l: number) => 2 * Math.PI * f * l;
export const drillsA = {
  decibel: (): Exercise => { if (Math.random() < 0.5) { const p = any([1, 2, 5, 10]), d = any([3, 6, 10, 13, 16, 20]); return { ask: `${p} W hinein, ${d} dB Verstärkung. Was kommt heraus?`, unit: 'W', right: p * 10 ** (d / 10), how: `${p} W · 10^(${d}÷10) = ${num(p * 10 ** (d / 10), 3)} W` }; } const u = any([2, 4, 5, 10, 15]); return { ask: `Die Spannung wird ${u}-mal so groß. Wie viel dB?`, unit: 'dB', right: 20 * Math.log10(u), how: `20 · log(${u}) = ${num(20 * Math.log10(u), 3)} dB` }; },
  capacitor: (): Exercise => { const f = any([1, 3.6, 7.1, 14.2, 100, 145]), c = any([10, 47, 100, 1000]); return { ask: `Kondensator ${num(c)} pF bei ${num(f)} MHz. Blindwiderstand?`, unit: 'Ω', right: xc(f * 1e6, c * 1e-12), how: `1 ÷ (2π · ${num(f)}·10⁶ · ${num(c)}·10⁻¹²) = ${num(xc(f * 1e6, c * 1e-12), 3)} Ω` }; },
  reactance: (): Exercise => { const f = any([1, 3.6, 7.1, 14.2, 100, 145]); if (Math.random() < 0.5) { const c = any([10, 47, 100, 1000]); return { ask: `Kondensator ${num(c)} pF bei ${num(f)} MHz. Blindwiderstand?`, unit: 'Ω', right: xc(f * 1e6, c * 1e-12), how: `1 ÷ (2π · ${num(f)}·10⁶ · ${num(c)}·10⁻¹²) = ${num(xc(f * 1e6, c * 1e-12), 3)} Ω` }; } const l = any([0.5, 1, 3, 10, 100]); return { ask: `Spule ${num(l)} µH bei ${num(f)} MHz. Blindwiderstand?`, unit: 'Ω', right: xl(f * 1e6, l * 1e-6), how: `2π · ${num(f)}·10⁶ · ${num(l)}·10⁻⁶ = ${num(xl(f * 1e6, l * 1e-6), 3)} Ω` }; },
  turns: (): Exercise => { const a = any([1.5, 30, 250, 1250]), n = any([10, 14, 20, 50, 100]), l = a * n * n; return Math.random() < 0.5 ? { ask: `Ringkern mit AL = ${num(a)} nH und ${n} Windungen. Induktivität?`, unit: 'µH', right: l / 1000, how: `${n}² · ${num(a)} nH = ${num(l)} nH = ${num(l / 1000)} µH` } : { ask: `AL = ${num(a)} nH, gewünscht sind ${num(l / 1000)} µH. Wie viele Windungen?`, unit: 'Windungen', right: n, how: `√(${num(l)} nH ÷ ${num(a)} nH) = ${n}` }; },
  inner: (): Exercise => { const u = any([5, 12.5, 13.8]), d = any([0.2, 0.5, 1.1]), i = any([0.9, 2, 4, 20]); return { ask: `Leerlauf ${num(u)} V, bei ${num(i)} A nur noch ${num(u - d)} V. Innenwiderstand?`, unit: 'Ω', right: d / i, how: `${num(d)} V ÷ ${num(i)} A = ${num(d / i, 3)} Ω` }; },
  smeter: (): Exercise => { const a = any([4, 5, 6, 7, 8]), over = any([0, 4, 8, 10, 20]), d = (9 - a) * 6 + over; return { ask: `Die Anzeige steigt von S${a} auf S9${over ? ` + ${over} dB` : ''}. Wie viel dB sind das?`, unit: 'dB', right: d, how: `${9 - a} Stufen · 6 dB${over ? ` + ${over} dB` : ''} = ${d} dB, also ${num(10 ** (d / 10), 3)}-fache Leistung` }; },
  carson: (): Exercise => { const h = any([1.8, 2.3, 2.5, 5]), m = any([2, 2.7, 3]); return { ask: `Hub ${num(h)} kHz, höchste Modulationsfrequenz ${num(m)} kHz. Bandbreite?`, unit: 'kHz', right: 2 * (h + m), how: `2 · (${num(h)} + ${num(m)}) = ${num(2 * (h + m))} kHz` }; },
  ppm: (): Exercise => { const f = any([14.1, 29, 100, 145, 435, 1296]), p = any([0.1, 1, 2.5, 10]); return { ask: `${num(p)} ppm bei ${num(f)} MHz. Wie viel Hertz?`, unit: 'Hz', right: f * p, how: `1 ppm ist 1 Hz je MHz: ${num(f)} · ${num(p)} = ${num(f * p)} Hz` }; },
  harmonic: (): Exercise => { const f = any([3.6, 7.05, 14.2, 21.2, 29.5, 144.3]), n = any([2, 3, 4, 5]), over = Math.random() < 0.5; return { ask: over ? `${n - 1}. Oberwelle von ${num(f)} MHz?` : `${n}. Harmonische von ${num(f)} MHz?`, unit: 'MHz', right: f * n, how: `${over ? `Die ${n - 1}. Oberwelle ist die ${n}. Harmonische: ` : ''}${n} · ${num(f)} = ${num(f * n, 6)} MHz` }; },
  quarter: (): Exercise => { const a = any([50, 60, 100, 240]), b = any([200, 240, 300, 450, 600]); return { ask: `${a} Ω sollen über eine λ/4-Leitung an ${b} Ω angepasst werden. Welcher Wellenwiderstand?`, unit: 'Ω', right: Math.sqrt(a * b), how: `√(${a} · ${b}) = ${num(Math.sqrt(a * b), 3)} Ω` }; },
  shannon: (): Exercise => { const b = any([500, 2700, 10000]), s = any([-20, -10, 0, 10, 20, 30]), c = b * Math.log2(1 + 10 ** (s / 10)); return { ask: `Bandbreite ${num(b)} Hz, SNR ${s} dB. Höchste Bitrate?`, unit: 'bit/s', right: c, how: `SNR als Faktor: ${num(10 ** (s / 10))}. ${num(b)} · log₂(1 + ${num(10 ** (s / 10))}) = ${num(c, 3)} bit/s` }; },
};

/** Resistor and coil or capacitor in series: the two parts stand at a right angle. */
export function Impedance({ start = 'c' }: { start?: 'c' | 'l' }) {
  const [kind, setKind] = useState<'c' | 'l'>(start), [r, setR] = useState(100), [f, setF] = useState(1), x = kind === 'c' ? xc(f * 1e6, 1e-9) : xl(f * 1e6, 100e-6), z = Math.hypot(r, x);
  return <Box title="Wirk- und Blindwiderstand in Reihe">
    <Pick label="Bauteil" of={[['c', 'R und 1 nF'], ['l', 'R und 100 µH']]} value={kind} set={setKind} />
    <Plot height={190} label={`Dreieck aus ${de(r)} Ohm und ${de(x, 0)} Ohm`} draw={(g, w, h, c) => { const k = Math.min((w - 90) / r, (h - 44) / x), x0 = 40, s = kind === 'c' ? 1 : -1, y0 = s > 0 ? 22 : h - 22, y1 = y0 + s * x * k; g.lineWidth = 3; const go = (a: number, b: number, d: number, e: number, col: string) => { g.strokeStyle = col; g.beginPath(); g.moveTo(a, b); g.lineTo(d, e); g.stroke(); }; go(x0, y0, x0 + r * k, y0, c.live); go(x0 + r * k, y0, x0 + r * k, y1, c.accent); go(x0, y0, x0 + r * k, y1, c.text); g.fillStyle = c.muted; g.fillText('R', x0 + (r * k) / 2, y0 - s * 6 + 4); g.fillText(kind === 'c' ? 'X_C' : 'X_L', x0 + r * k + 8, (y0 + y1) / 2 + 4); g.fillText('Z', x0 + (r * k) / 2 - 16, (y0 + y1) / 2 + 4); }} />
    <Slider name="R" min={10} max={500} step={10} value={r} set={setR} text={`${r} Ω`} />
    <Slider name="Frequenz" min={0.3} max={5} step={0.1} value={f} set={setF} text={`${de(f, 1)} MHz`} />
    <p class="sum" role="status">X = {de(x, 0)} Ω, Z = √({r}² + {de(x, 0)}²) = <b>{de(z, 0)} Ω</b>. Der Strom eilt {kind === 'c' ? 'vor' : 'nach'} um {de((Math.atan2(x, r) * 180) / Math.PI, 0)}°.</p>
  </Box>;
}

/** Rectifier with a storage capacitor. */
export function Rectifier() {
  const [full, setFull] = useState<'ein' | 'voll'>('voll'), [cap, setCap] = useState(30), [load, setLoad] = useState(8), u = 15, peak = u * Math.SQRT2, tau = (peak / Math.max(load / 10, 0.01)) * cap * 0.1, raw = (t: number) => { const s = peak * Math.sin(2 * Math.PI * 50 * t / 1000); return full === 'voll' ? Math.abs(s) : Math.max(0, s); };
  const wave: number[] = []; let v = 0; for (let i = 0; i < 4000; i++) { const t = i / 50; v = load === 0 ? Math.max(v, raw(t)) : cap === 0 ? raw(t) : Math.max(raw(t), v * Math.exp(-0.02 / tau)); wave.push(v); }
  const last = wave.slice(2000), ripple = Math.max(...last) - Math.min(...last);
  return <Box title="Gleichrichter mit Siebkondensator">
    <Pick label="Schaltung" of={[['ein', 'Einweg'], ['voll', 'Brücke']]} value={full} set={setFull} />
    <Plot height={150} label="Ausgangsspannung" draw={(g, w, h, c) => { const y = (x: number) => h - 8 - (x / peak) * (h - 20); g.lineWidth = 1; curve(g, w, (x) => y(raw((x / w) * 40)), c.muted); g.lineWidth = 2.5; curve(g, w, (x) => y(wave[2000 + Math.min(1999, Math.floor((x / w) * 2000))]), c.live); }} />
    <Slider name="Kondensator" min={0} max={100} value={cap} set={setCap} text={cap ? `${cap * 100} µF` : 'keiner'} />
    <Slider name="Laststrom" min={0} max={30} value={load} set={setLoad} text={load ? `${de(load / 10)} A` : 'Leerlauf'} />
    <p class="sum" role="status">15 V effektiv, Spitze {de(peak, 1)} V. Restwelligkeit <b>{de(ripple, 1)} V</b> mit <b>{full === 'voll' ? 100 : 50} Hz</b></p><p class="muted"><small>Ideale Dioden, Last als Widerstand.</small></p>
  </Box>;
}

const CLASSES = { a: ['A', 1, 'etwa 40 %', 'hoch', 'sehr gering'], ab: ['AB', 0.25, 'dazwischen', 'klein', 'gering'], b: ['B', 0, 'bis 80 %', 'sehr gering', 'gering'], c: ['C', -0.5, '80 bis 87 %', 'null', 'hoch'] } as const;
export function Classes() {
  const [k, set] = useState<keyof typeof CLASSES>('a'), [n, bias, eff, rest, harm] = CLASSES[k];
  return <Box title="Arbeitspunkt verschieben">
    <Pick label="Betriebsart" of={[['a', 'A'], ['ab', 'AB'], ['b', 'B'], ['c', 'C']]} value={k} set={set} />
    <Plot height={150} label={`Kollektorstrom im ${n}-Betrieb`} draw={(g, w, h, c) => { const y0 = h - 10, y = (v: number) => y0 - v * (h - 24) / 2; g.strokeStyle = c.line; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); g.lineWidth = 1; g.setLineDash([4, 4]); curve(g, w, (x) => Math.min(y0 + 9, y(bias + Math.sin((x / w) * 6 * Math.PI))), c.muted); g.setLineDash([]); g.lineWidth = 3; curve(g, w, (x) => y(Math.max(0, bias + Math.sin((x / w) * 6 * Math.PI))), c.live); }} />
    <p class="sum" role="status">Wirkungsgrad <b>{eff}</b>, Ruhestrom <b>{rest}</b>, Oberschwingungen <b>{harm}</b>. {k === 'c' ? 'Für SSB ungeeignet: Zu viel vom Signal fehlt.' : 'Für SSB geeignet.'}</p>
  </Box>;
}

/** Sum of harmonics, in time and as a spectrum. */
export function Harmonics() {
  const [kind, setKind] = useState<'recht' | 'saege'>('recht'), [n, setN] = useState(1), amp = (i: number) => (kind === 'recht' ? (i % 2 ? 1 / i : 0) : (i % 2 ? 1 : -1) / i);
  return <Box title="Aus Sinus wird Rechteck">
    <Pick label="Form" of={[['recht', 'Rechteck'], ['saege', 'Sägezahn']]} value={kind} set={setKind} />
    <Plot height={130} label="Verlauf über die Zeit" draw={(g, w, h, c) => { g.lineWidth = 2.5; curve(g, w, (x) => { let s = 0; for (let i = 1; i <= n; i++) s += amp(i) * Math.sin((i * 4 * Math.PI * x) / w); return h / 2 - s * h * (kind === 'recht' ? 0.36 : 0.24); }, c.live); }} />
    <Plot height={100} label="Spektrum" draw={(g, w, h, c) => { g.fillStyle = c.accent; for (let i = 1; i <= n; i++) { const a = Math.abs(amp(i)) * (h - 26); g.fillRect((i / 16) * w - 3, h - 16 - a, 6, a); } g.fillStyle = c.muted; g.textAlign = 'center'; for (let i = 1; i <= 15; i += 2) g.fillText(`${i}f`, (i / 16) * w, h - 3); g.textAlign = 'left'; }} />
    <Slider name="Bis zur" min={1} max={15} value={n} set={setN} text={`${n}. Harmonischen`} />
    <p class="sum" role="status">{n === 1 ? 'Ein reiner Sinus: eine einzige Linie.' : kind === 'recht' ? 'Nur ungeradzahlige Vielfache: 1f, 3f, 5f … Je mehr, desto eckiger.' : 'Alle Vielfachen, gerade und ungerade.'}</p>
  </Box>;
}

const STARS = { bpsk: [[-1, 0], [1, 0]], qpsk: [[-1, -1], [-1, 1], [1, -1], [1, 1]].map((p) => p.map((v) => v / Math.SQRT2)), qam: [-3, -1, 1, 3].flatMap((i) => [-3, -1, 1, 3].map((q) => [i / Math.sqrt(10), q / Math.sqrt(10)])) };
export function Constellation() {
  const [k, set] = useState<keyof typeof STARS>('qpsk'), [snr, setSnr] = useState(20), stars = STARS[k], bits = Math.log2(stars.length), s = Math.sqrt(10 ** (-snr / 10) / 2), dots = [...Array(400)].map((_, i) => { const a = (Math.sin(i * 12.9898) * 43758.5453) % 1, b = (Math.sin(i * 78.233) * 12345.678) % 1, r = s * Math.sqrt(-2 * Math.log(Math.abs(a) + 1e-9)), t = 2 * Math.PI * b, p = stars[i % stars.length]; return [p[0] + r * Math.cos(t), p[1] + r * Math.sin(t), i % stars.length]; });
  const wrong = dots.filter((d) => stars.reduce((m, p, i) => (Math.hypot(p[0] - d[0], p[1] - d[1]) < Math.hypot(stars[m][0] - d[0], stars[m][1] - d[1]) ? i : m), 0) !== d[2]).length;
  return <Box title="Konstellationsdiagramm">
    <Pick label="Verfahren" of={[['bpsk', 'BPSK'], ['qpsk', 'QPSK'], ['qam', '16-QAM']]} value={k} set={set} />
    <Plot height={220} label={`${stars.length} Punkte in der I/Q-Ebene`} draw={(g, w, h, c) => { const m = w / 2, y = h / 2, r = h * 0.33; g.strokeStyle = c.line; g.beginPath(); g.moveTo(m - r * 1.45, y); g.lineTo(m + r * 1.45, y); g.moveTo(m, 6); g.lineTo(m, h - 6); g.stroke(); g.fillStyle = c.live; for (const d of dots) g.fillRect(m + d[0] * r - 1.5, y - d[1] * r - 1.5, 3, 3); g.fillStyle = c.accent; for (const p of stars) { g.beginPath(); g.arc(m + p[0] * r, y - p[1] * r, 4, 0, 7); g.fill(); } g.fillStyle = c.muted; g.fillText('I', m + r * 1.45 + 5, y + 4); g.fillText('Q', m + 6, 14); }} />
    <Slider name="Signal zu Rauschen" min={0} max={30} value={snr} set={setSnr} text={`${snr} dB`} />
    <p class="sum" role="status">{stars.length} Punkte = <b>{bits} Bit je Symbol</b>. {wrong ? `${wrong} von 400 Symbolen landen beim falschen Punkt.` : 'Jedes Symbol wird richtig erkannt.'}</p>
  </Box>;
}

export const quantise = (v: number, bits: number, range: number) => { const q = (2 * range) / 2 ** bits; return Math.max(-range, Math.min(range - q, Math.round(v / q) * q)); };
export function Quantise() {
  const [bits, setBits] = useState(4), [range, setRange] = useState(2), q = (2 * range) / 2 ** bits;
  return <Box title="Umsetzen und zurück">
    <Plot height={170} label="Sinus und umgesetztes Signal" draw={(g, w, h, c) => { const y = (v: number) => h / 2 - (v / 2) * (h / 2 - 8), s = (x: number) => 1.5 * Math.sin((x / w) * 4 * Math.PI); g.lineWidth = 1; curve(g, w, (x) => y(s(x)), c.muted); g.lineWidth = 2.5; curve(g, w, (x) => y(quantise(s(x), bits, range)), c.live); }} />
    <Slider name="Auflösung" min={2} max={12} value={bits} set={setBits} text={`${bits} bit`} />
    <Pick label="Wertebereich" of={[['2', '−2 bis 2 V'], ['1', '−1 bis 1 V']]} value={String(range) as '2'} set={(v) => setRange(Number(v))} />
    <p class="sum" role="status">2^{bits} = <b>{2 ** bits} Stufen</b> zu {si(q, 'V')}. {range < 1.5 ? 'Der Sinus mit 1,5 V passt nicht hinein: oben und unten abgeschnitten.' : bits < 6 ? 'Deutliche Treppe.' : 'Kaum noch vom Original zu unterscheiden.'}</p>
  </Box>;
}

/** Input impedance of a line without losses. */
export const seen = (load: number, z0: number, turn: number) => { const t = Math.tan(2 * Math.PI * turn), re = z0 * load, im = z0 * z0 * t, a = z0, b = load * t; return Math.hypot(re, im) / Math.hypot(a, b); };
export function Line() {
  const [load, setLoad] = useState(2), [z0, setZ] = useState(120), [turn, setTurn] = useState(25), loads = [0.01, 50, 60, 240, 1e6], z = seen(loads[load], z0, turn / 100), name = (v: number) => (v < 1 ? 'nahe 0 Ω' : v > 1e5 ? 'sehr hochohmig' : `${de(v, 0)} Ω`);
  return <Box title="Was sieht der Sender am Kabelanfang?">
    <Plot height={130} label="Impedanz entlang der Leitung" draw={(g, w, h, c) => { const y = (v: number) => h - 8 - (Math.min(4, Math.max(0, Math.log10(Math.max(v, 1)))) / 4) * (h - 18); g.lineWidth = 2.5; curve(g, w, (x) => y(seen(loads[load], z0, x / w / 2)), c.live); g.strokeStyle = c.accent; g.lineWidth = 2; g.beginPath(); g.moveTo((turn / 50) * w, 0); g.lineTo((turn / 50) * w, h); g.stroke(); g.fillStyle = c.muted; g.fillText('Antenne', 4, 12); g.fillText('λ/4', w / 2 + 4, h - 4); }} />
    <Pick label="Am Ende" of={[['0', 'Kurzschluss'], ['1', '50 Ω'], ['2', '60 Ω'], ['3', '240 Ω'], ['4', 'offen']]} value={String(load) as '1'} set={(v) => setLoad(Number(v))} />
    <Slider name="Wellenwiderstand" min={50} max={600} step={10} value={z0} set={setZ} text={`${z0} Ω`} />
    <Slider name="Länge" min={0} max={50} value={turn} set={setTurn} text={turn === 25 ? 'λ/4' : turn === 50 ? 'λ/2' : `${de(turn / 100)} λ`} />
    <p class="sum" role="status">Betrag der Impedanz am Anfang: <b>{name(z)}</b>{turn === 50 && ', genau wie am Ende'}{turn === 25 && load > 0 && load < 4 && `. ${z0}² ÷ ${loads[load]} = ${de((z0 * z0) / loads[load], 0)}`}</p>
  </Box>;
}

export function Parity() {
  const [bits, set] = useState([1, 0, 1, 1, 0, 1, 0, 0]), odd = bits.reduce((s, b) => s + b, 0) % 2 === 1, right = [1, 0, 1, 1, 0, 1, 0, 0], wrong = bits.filter((b, i) => b !== right[i]).length;
  return <Box title="Bits verfälschen">
    <p>Gesendet wurde 1011010 und das Prüfbit 0, zusammen eine gerade Zahl von Einsen. Kippe unterwegs beliebige Bits.</p>
    <div class="bits">{bits.map((b, i) => <button key={i} aria-pressed={!!b} aria-label={`Bit ${i + 1} ist ${b}`} onClick={() => set(bits.map((x, j) => (j === i ? 1 - x : x)))}>{b}{i === 7 && <small>Prüfbit</small>}</button>)}</div>
    <p class="sum" role="status">{wrong === 0 ? 'Alles richtig angekommen.' : <>{wrong} {wrong === 1 ? 'Bit' : 'Bits'} falsch. Der Empfänger meldet: <b>{odd ? 'Fehler erkannt' : 'alles in Ordnung (und irrt sich!)'}</b></>}</p>
  </Box>;
}

// --- Curves with sliders --------------------------------------------------------------------------------------------
export const Depth = () => <Try title="Modulationsgrad einstellen" knobs={[{ name: 'Modulationsgrad', min: 0, max: 150, step: 5, at: 50, show: (v) => `${v} %` }]} label="AM-Signal" draw={([m]) => (g, w, h, c) => { const env = (x: number) => Math.max(0, 1 + (m / 100) * Math.sin((x / w) * 4 * Math.PI)) * h * 0.19; g.lineWidth = 1; curve(g, w, (x) => h / 2 - env(x) * Math.sin(x * 0.9), c.live); g.lineWidth = 2; curve(g, w, (x) => h / 2 - env(x), c.accent); curve(g, w, (x) => h / 2 + env(x), c.accent); }} say={([m]) => (m > 100 ? <><b>Übermoduliert:</b> Das Signal setzt zeitweise ganz aus. Es entsteht Splatter.</> : m === 100 ? <><b>100 %:</b> Die Hüllkurve berührt gerade die Mitte.</> : m === 0 ? 'Nur der Träger.' : <>Die Hüllkurve schwankt um <b>{m} %</b> um ihren Mittelwert.</>)} />;
export const Coupling = () => <Try title="Zwei gekoppelte Schwingkreise" knobs={[{ name: 'Kopplung', min: 20, max: 300, step: 10, at: 100, show: (v) => (v < 100 ? 'lose' : v === 100 ? 'kritisch' : 'überkritisch') }]} label="Durchlasskurve" draw={([k]) => (g, w, h, c) => { const q = k / 100; g.lineWidth = 2.5; curve(g, w, (x) => { const d = ((x / w) * 2 - 1) * 6, a = (2 * q) / Math.sqrt((1 + q * q - d * d) ** 2 + 4 * d * d); return h - 8 - a * (h - 20); }, c.live); }} say={([k]) => (k < 100 ? 'Lose: ein schmaler Gipfel, der niedriger wird.' : k === 100 ? <><b>Kritisch:</b> so breit wie möglich und oben noch eben.</> : <><b>Überkritisch:</b> zwei Höcker mit einer Delle in der Mitte.</>)} />;
export const Key = () => <Try title="Morsezeichen formen" knobs={[{ name: 'Flanke', min: 0, max: 10, at: 0, show: (v) => (v ? `${v} ms` : 'schlagartig') }]} label="Hüllkurve und belegte Breite" draw={([r]) => (g, w, h, c) => { const m = w * 0.55, a = m * 0.2, b = m * 0.8, k = (r / 10) * m * 0.17 + 0.5, s = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : (1 - Math.cos(Math.PI * t)) / 2), env = (x: number) => s((x - a) / k + 0.5) * s((b - x) / k + 0.5) * h * 0.38; g.lineWidth = 1; curve(g, m, (x) => h / 2 - env(x) * Math.sin(x * 1.3), c.live); g.lineWidth = 2; g.save(); g.translate(m + 14, 0); curve(g, w - m - 18, (x) => { const d = Math.abs(x / (w - m - 18) - 0.5) * 60; return h - 10 - (h - 24) * Math.max(0.02, 1 / (1 + (d / 1.5) ** (1 + r * 0.35))); }, c.accent); g.restore(); }} say={([r]) => (r < 2 ? <><b>Tastklicks:</b> Harte Flanken machen das Signal breit.</> : <>Weiche Flanken: Das Signal bleibt <b>schmal</b>.</>)} note="Rechts schematisch: belegte Breite um die Sendefrequenz." />;
export const Bands28 = () => <Try title="Strom auf einem Dipol für 80 m" knobs={[{ name: 'Erregung', min: 0, max: 3, at: 0, show: (v) => `${[3.5, 7, 14, 28][v]} MHz` }]} label="Betrag des Stroms" draw={([n]) => (g, w, h, c) => { const k = 2 ** n, y0 = h - 24; g.strokeStyle = c.muted; g.lineWidth = 3; g.beginPath(); g.moveTo(10, y0 + 10); g.lineTo(w / 2 - 5, y0 + 10); g.moveTo(w / 2 + 5, y0 + 10); g.lineTo(w - 10, y0 + 10); g.stroke(); g.lineWidth = 2.5; curve(g, w, (x) => y0 - Math.abs(Math.sin(k * Math.PI * Math.min(1, Math.max(0, (x - 10) / (w - 20))))) * (y0 - 10), c.live); }} say={([n]) => (n === 0 ? <><b>Ein Bauch</b>, Strombauch in der Mitte: stromgespeist, niederohmig.</> : <><b>{2 ** n} Bäuche</b>, in der Mitte kein Strom: spannungsgespeist, hochohmig.</>)} />;
