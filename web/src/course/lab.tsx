// The laboratory for classes E and A: measuring, circuits, signals and antennas. As in widgets.tsx everything shown is calculated.
import { useState } from 'preact/hooks';
import { Box, curve, de, Pick, Plot, si, Slider } from './widgets';

/** Sliders and what follows from them. Most formulas need nothing more to be understood. */
export interface Knob { name: string; min: number; max: number; step?: number; at: number; show: (v: number) => string }
export function Try({ title, knobs, say, note, draw, label = '' }: { title: string; knobs: Knob[]; say: (v: number[]) => preact.ComponentChildren; note?: string; label?: string; draw?: (v: number[]) => Parameters<typeof Plot>[0]['draw'] }) {
  const [v, set] = useState(() => knobs.map((k) => k.at));
  return <Box title={title}>
    {draw && <Plot height={150} label={label || title} draw={draw(v)} />}
    {knobs.map((k, i) => <Slider key={k.name} name={k.name} min={k.min} max={k.max} step={k.step ?? 1} value={v[i]} set={(x) => set(v.map((y, j) => (j === i ? x : y)))} text={k.show(v[i])} />)}
    <p class="sum" role="status">{say(v)}</p>
    {note && <p class="muted"><small>{note}</small></p>}
  </Box>;
}
/** Endless small tasks with a number as the answer. */
export interface Exercise { ask: string; unit: string; right: number; how: string }
export const numberOf = (s: string) => (/\d/.test(s) ? Number(s.trim().replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.').replace('−', '-')) : NaN);
export function Drill({ title, make, close = 0.03 }: { title: string; make: () => Exercise; close?: number }) {
  const [q, set] = useState(make), [text, setText] = useState(''), [open, setOpen] = useState(false), [good, setGood] = useState(0), v = numberOf(text), ok = Math.abs(v - q.right) <= Math.abs(q.right) * close + 1e-12;
  return <Box title={title}>
    <p class="card-text"><b>{q.ask}</b></p>
    <p><input class="short" inputMode="decimal" aria-label={`Ergebnis in ${q.unit}`} value={text} onInput={(e) => setText(e.currentTarget.value)} /> <b>{q.unit}</b></p>
    <p role="status">{ok ? <><b>✓ Stimmt!</b> {q.how}</> : open ? q.how : <span class="muted">{text ? 'Noch nicht. ' : ''}{good > 0 && `${good} geschafft. `}</span>} {ok ? <button class="link" onClick={() => { set(make()); setText(''); setOpen(false); if (!open) setGood(good + 1); }}>Nächste Aufgabe</button> : !open && <button class="link" onClick={() => setOpen(true)}>Rechenweg zeigen</button>}</p>
  </Box>;
}
const any = <T,>(v: readonly T[]): T => v[Math.floor(Math.random() * v.length)];
const num = (v: number, n = 4) => Number(v.toPrecision(n)).toLocaleString('de', { maximumFractionDigits: 9 });
export const drills = {
  wave: (): Exercise => { if (Math.random() < 0.5) { const f = any([1.84, 3.6, 7.1, 14.2, 21, 28.5, 50.1, 145, 433, 1296]); return { ask: `Wie lang ist die Welle bei ${num(f)} MHz?`, unit: 'm', right: 300 / f, how: `300 ÷ ${num(f)} = ${num(300 / f, 3)} m` }; } const l = any([0.03, 0.1, 0.7, 2, 6, 10, 15, 20, 40, 80]); return { ask: `Welche Frequenz gehört zu ${num(l)} m Wellenlänge?`, unit: 'MHz', right: 300 / l, how: `300 ÷ ${num(l)} = ${num(300 / l, 4)} MHz` }; },
  peak: (): Exercise => { const u = any([5, 8, 12, 24, 48, 230]), k = any([0, 1, 2]); return k === 0 ? { ask: `Effektivwert ${u} V, Sinus. Wie groß ist der Spitzenwert?`, unit: 'V', right: u * Math.SQRT2, how: `${u} V · 1,414 = ${num(u * Math.SQRT2, 3)} V` } : k === 1 ? { ask: `Effektivwert ${u} V, Sinus. Wie groß ist der Spitze-Spitze-Wert?`, unit: 'V', right: u * 2 * Math.SQRT2, how: `${u} V · 1,414 · 2 = ${num(u * 2 * Math.SQRT2, 3)} V` } : { ask: `Spitzenwert ${u} V, Sinus. Wie groß ist der Effektivwert?`, unit: 'V', right: u / Math.SQRT2, how: `${u} V ÷ 1,414 = ${num(u / Math.SQRT2, 3)} V` }; },
  smd: (): Exercise => { const a = any([10, 22, 33, 47, 56, 68, 82]), z = any([0, 1, 2, 3, 4]); return { ask: `Auf dem SMD-Widerstand steht ${a}${z}.`, unit: 'Ω', right: a * 10 ** z, how: `${a}, dann ${z} ${z === 1 ? 'Null' : 'Nullen'}: ${num(a * 10 ** z)} Ω` }; },
  binary: (): Exercise => { const v = 16 + Math.floor(Math.random() * 239), s = v.toString(2).padStart(8, '0'); return { ask: `Dualzahl ${s}`, unit: 'dezimal', right: v, how: `${[...s].map((x, i) => (x === '1' ? 2 ** (7 - i) : 0)).filter(Boolean).join(' + ')} = ${v}` }; },
  led: (): Exercise => { const u = any([5, 9, 12, 13.8]), f = any([1.4, 1.75, 2, 3.2]), i = any([10, 20, 25]); const r = (u - f) / (i / 1000); return { ask: `LED mit ${num(f)} V und ${i} mA an ${num(u)} V. Vorwiderstand?`, unit: 'Ω', right: r, how: `(${num(u)} V − ${num(f)} V) ÷ ${num(i / 1000)} A = ${num(r, 3)} Ω` }; },
  eirp: (): Exercise => { const p = any([5, 10, 50, 75, 100]), c = any([1, 2, 3]), g = any([0, 3, 5, 8, 11]), d = g + 2.15 - c; return { ask: `${p} W Sender, ${c} dB Kabelverlust, Antenne ${g} dBd. EIRP?`, unit: 'W', right: p * 10 ** (d / 10), how: `${num(g)} + 2,15 − ${c} = ${num(d)} dB, das ist Faktor ${num(10 ** (d / 10), 3)}. Mal ${p} W = ${num(p * 10 ** (d / 10), 3)} W` }; },
  powers: (): Exercise => { const v = any([[4.2, 'MHz', 'kHz', 1000], [0.22, 'µF', 'nF', 1000], [0.5, 'W', 'mW', 1000], [0.01, 'mV', 'µV', 1000], [0.002, 'MΩ', 'kΩ', 1000], [47, 'nF', 'pF', 1000], [3750, 'kHz', 'MHz', 0.001], [420, 'µA', 'mA', 0.001], [22000, 'pF', 'nF', 0.001], [1500, 'Ω', 'kΩ', 0.001]] as [number, string, string, number][]); return { ask: `${num(v[0])} ${v[1]} = ?`, unit: v[2], right: v[0] * v[3], how: v[3] > 1 ? 'Kleinere Einheit, größere Zahl: Komma drei Stellen nach rechts.' : 'Größere Einheit, kleinere Zahl: Komma drei Stellen nach links.' }; },
  resonance: (): Exercise => { const l = any([1, 2.2, 10, 100]), c = any([10, 47, 100, 220]), f = 1 / (2 * Math.PI * Math.sqrt(l * 1e-6 * c * 1e-12)) / 1e6; return { ask: `L = ${num(l)} µH, C = ${c} pF. Resonanzfrequenz?`, unit: 'MHz', right: f, how: `1 ÷ (2π · √(${num(l)}·10⁻⁶ · ${c}·10⁻¹²)) = ${num(f, 3)} MHz` }; },
  image: (): Exercise => { const f = any([7.1, 14.2, 28.5, 145]), z = any([0.455, 9, 10.7]), up = Math.random() < 0.5; return { ask: `Empfang ${num(f)} MHz, ZF ${num(z)} MHz, der Oszillator schwingt ${up ? 'oberhalb' : 'unterhalb'}. Spiegelfrequenz?`, unit: 'MHz', right: f + (up ? 2 : -2) * z, how: `${num(f)} ${up ? '+' : '−'} 2 · ${num(z)} = ${num(f + (up ? 2 : -2) * z, 6)} MHz` }; },
  field: (): Exercise => { const p = any([10, 75, 100, 750]), g = any([2.15, 5.15, 8.15, 12.15]), e = 28, eirp = p * 10 ** (g / 10), d = Math.sqrt(30 * eirp) / e; return { ask: `${p} W an einer Antenne mit ${num(g)} dBi, Grenzwert ${e} V/m. Sicherheitsabstand?`, unit: 'm', right: d, how: `EIRP = ${num(eirp, 4)} W, √(30 · ${num(eirp, 4)}) ÷ ${e} = ${num(d, 3)} m` }; },
};

// --- Measuring ------------------------------------------------------------------------------------------------------
export function Scope({ dc = false }: { dc?: boolean }) {
  const [amp, setAmp] = useState(6), [f, setF] = useState(250), [volt, setVolt] = useState(2), [time, setTime] = useState(0.5), T = 1000 / f;
  return <Box title="Oszilloskop">
    <Plot height={220} label={`Sinus, ${de(T / time, 1)} Kästchen lang, ${de((2 * amp) / volt, 1)} Kästchen hoch`} draw={(g, w, h, c) => {
      const cx = w / 10, cy = h / 6; g.strokeStyle = c.line; g.lineWidth = 1; g.beginPath(); for (let i = 0; i <= 10; i++) { g.moveTo(i * cx, 0); g.lineTo(i * cx, h); } for (let i = 0; i <= 6; i++) { g.moveTo(0, i * cy); g.lineTo(w, i * cy); } g.stroke();
      const y = (u: number) => h / 2 - (u / volt) * cy; g.lineWidth = 2.5; curve(g, w, (x) => y(amp * Math.sin((2 * Math.PI * (x / cx) * time) / T)), c.live);
      if (dc) { g.lineWidth = 1.5; g.setLineDash([6, 4]); g.strokeStyle = c.accent; g.beginPath(); g.moveTo(0, y(amp / Math.SQRT2)); g.lineTo(w, y(amp / Math.SQRT2)); g.stroke(); g.setLineDash([]); g.fillStyle = c.accent; g.fillText('Effektivwert', 6, y(amp / Math.SQRT2) - 5); }
    }} />
    <Slider name="Signal: Spitze" min={1} max={12} step={0.5} value={amp} set={setAmp} text={`${de(amp)} V`} />
    <Slider name="Signal: Frequenz" min={100} max={2000} step={50} value={f} set={setF} text={`${f} Hz`} />
    <Pick label="Volt je Kästchen" of={([['1', '1 V/Div'], ['2', '2 V/Div'], ['5', '5 V/Div']] as const)} value={String(volt) as '1'} set={(v) => setVolt(Number(v))} />
    <Pick label="Zeit je Kästchen" of={([['0.1', '0,1 ms/Div'], ['0.25', '0,25 ms/Div'], ['0.5', '0,5 ms/Div'], ['1', '1 ms/Div']] as const)} value={String(time) as '1'} set={(v) => setTime(Number(v))} />
    <p class="sum">Höhe: {de((2 * amp) / volt, 1)} Kästchen · {volt} V = <b>{de(2 * amp)} V Spitze-Spitze</b>, effektiv {de(amp / Math.SQRT2)} V<br />Länge: {de(T / time)} Kästchen · {de(time)} ms = <b>{de(T, 3)} ms</b>, also f = 1 ÷ T = <b>{de(f)} Hz</b></p>
  </Box>;
}

// --- Circuits -------------------------------------------------------------------------------------------------------
const par = (...v: number[]) => 1 / v.reduce((s, x) => s + 1 / x, 0);
type Net = 'reihe' | 'parallel' | 'davor' | 'daneben';
/** Total of three parts; capacitors behave the other way round. */
export const total = (net: Net, [a, b, c]: number[], capacitor = false) => { const r = capacitor ? par : (...v: number[]) => v.reduce((s, x) => s + x, 0), p = capacitor ? (...v: number[]) => v.reduce((s, x) => s + x, 0) : par; return net === 'reihe' ? r(a, b, c) : net === 'parallel' ? p(a, b, c) : net === 'davor' ? r(a, p(b, c)) : p(r(a, b), c); };
export function Network({ capacitor = false }: { capacitor?: boolean }) {
  const [net, setNet] = useState<Net>('davor'), [v, set] = useState([10, 20, 20]), u = capacitor ? 'nF' : 'kΩ', n = capacitor ? 'C' : 'R', all = total(net, v, capacitor), pair = net === 'davor' ? total('parallel', [v[1], v[2], capacitor ? 0 : 1e12], capacitor) : net === 'daneben' ? total('reihe', [v[0], v[1], capacitor ? 1e12 : 0], capacitor) : 0;
  const part = (x: number, y: number, name: string) => (capacitor ? <g key={name}><path d={`M${x} ${y}h16M${x + 24} ${y}h16M${x + 16} ${y - 11}v22M${x + 24} ${y - 11}v22`} /><text x={x + 20} y={y - 15}>{name}</text></g> : <g key={name}><path d={`M${x} ${y}h6M${x + 34} ${y}h6`} /><rect x={x + 6} y={y - 6} width="28" height="12" /><text x={x + 20} y={y - 11}>{name}</text></g>);
  return <Box title={capacitor ? 'Kondensatoren zusammenschalten' : 'Widerstände zusammenschalten'}>
    <Pick label="Schaltung" of={[['reihe', 'alle in Reihe'], ['parallel', 'alle parallel'], ['davor', 'einer vor zwei parallelen'], ['daneben', 'einer neben zwei in Reihe']]} value={net} set={setNet} />
    <svg class="wires" viewBox="0 0 220 110" role="img" aria-label="Schaltplan">
      {net === 'reihe' && <>{part(30, 55, `${n}1`)}{part(90, 55, `${n}2`)}{part(150, 55, `${n}3`)}<path d="M10 55h20M70 55h20M130 55h20M190 55h20" /></>}
      {net === 'parallel' && <>{part(90, 25, `${n}1`)}{part(90, 57, `${n}2`)}{part(90, 90, `${n}3`)}<path d="M20 57h40M160 57h40M60 25v65M160 25v65M60 25h30M130 25h30M60 57h30M130 57h30M60 90h30M130 90h30" /></>}
      {net === 'davor' && <>{part(35, 55, `${n}1`)}{part(125, 30, `${n}2`)}{part(125, 80, `${n}3`)}<path d="M10 55h25M75 55h25M100 30v50M100 30h25M100 80h25M165 30h20M165 80h20M185 30v50M185 55h25" /></>}
      {net === 'daneben' && <>{part(55, 30, `${n}1`)}{part(120, 30, `${n}2`)}{part(90, 80, `${n}3`)}<path d="M10 55h25M35 30v50M35 30h20M95 30h25M160 30h25M35 80h55M130 80h55M185 30v50M185 55h25" /></>}
    </svg>
    {[0, 1, 2].map((i) => <Slider key={i} name={`${n}${i + 1}`} min={1} max={50} value={v[i]} set={(x) => set(v.map((y, k) => (k === i ? x : y)))} text={`${v[i]} ${u}`} />)}
    <p class="sum">{pair > 0 && <>Zuerst das Paar: {de(pair)} {u}. Dann </>}Gesamt: <b>{de(all)} {u}</b>. {net === 'parallel' && !capacitor ? 'Parallel ist immer kleiner als der kleinste.' : net === 'reihe' && capacitor ? 'Kondensatoren in Reihe: kleiner als der kleinste.' : ''}</p>
  </Box>;
}
export function Charge({ start = 'c' }: { start?: 'c' | 'l' }) {
  const [k, set] = useState<'c' | 'l'>(start), [r, setR] = useState(10), [x, setX] = useState(10), tau = k === 'c' ? r * x : (x / r) * 100;
  return <Box title="Einschalten: Was macht die Spannung?">
    <Pick label="Bauteil" of={[['c', 'Kondensator'], ['l', 'Spule']]} value={k} set={set} />
    <Plot height={150} label={k === 'c' ? 'Spannung am Kondensator steigt immer langsamer' : 'Spannung an der Spule springt hoch und fällt ab'} draw={(g, w, h, c) => { const T = 500; g.strokeStyle = c.line; g.beginPath(); g.moveTo(30, 8); g.lineTo(30, h - 18); g.lineTo(w, h - 18); g.stroke(); const y = (v: number) => h - 18 - v * (h - 40); g.lineWidth = 2.5; g.strokeStyle = c.live; g.beginPath(); for (let p = 0; p <= w - 30; p++) { const t = (p / (w - 30)) * T, v = k === 'c' ? 1 - Math.exp(-t / tau) : Math.exp(-t / tau); if (p) g.lineTo(30 + p, y(v)); else g.moveTo(30, y(v)); } g.stroke(); const px = 30 + (tau / T) * (w - 30); if (px < w) { g.setLineDash([4, 4]); g.lineWidth = 1; g.strokeStyle = c.accent; g.beginPath(); g.moveTo(px, 10); g.lineTo(px, h - 18); g.stroke(); g.setLineDash([]); g.fillStyle = c.accent; g.fillText('τ', px + 4, 20); } g.fillStyle = c.muted; g.fillText('U', 10, 18); g.fillText('Zeit →', w - 44, h - 4); }} />
    <Slider name="Widerstand R" min={2} max={30} value={r} set={setR} text={`${r} kΩ`} />
    <Slider name={k === 'c' ? 'Kapazität C' : 'Induktivität L'} min={1} max={k === 'c' ? 20 : 50} value={x} set={setX} text={`${x} ${k === 'c' ? 'µF' : 'H'}`} />
    <p class="sum">{k === 'c' ? <>τ = R · C = <b>{de(r * x)} ms</b>. Nach τ sind <b>63 %</b> erreicht, nach 5 τ ist der Kondensator praktisch voll.</> : <>τ = L ÷ R = <b>{de(x / r, 2)} ms</b>. Die Spule wehrt sich gegen den Strom: Zuerst liegt die ganze Spannung an ihr, nach τ noch <b>37 %</b>. (Zeitachse gestreckt)</>}</p>
  </Box>;
}
export function Conducts() {
  const [k, set] = useState<'si' | 'ge' | 'schottky' | 'led'>('si'), [a, setA] = useState(1.3), [b, setB] = useState(0.6), need = { si: 0.6, ge: 0.2, schottky: 0.2, led: 1.6 }[k], u = a - b, on = u >= need - 1e-9;
  return <Box title="Leitet die Diode?">
    <Pick label="Diode" of={[['si', 'Silizium'], ['ge', 'Germanium'], ['schottky', 'Schottky'], ['led', 'LED']]} value={k} set={set} />
    <svg class={`wires ${on ? 'live' : ''}`} viewBox="0 0 220 70" role="img" aria-label={on ? 'Diode leitet' : 'Diode sperrt'}><path d="M10 40h75M125 40h85M125 22v36" /><path class="fill" d="M85 22v36l40-18z" /><text x="45" y="30">Anode {de(a, 1)} V</text><text x="172" y="30">Kathode {de(b, 1)} V</text></svg>
    <Slider name="Anode" min={-6} max={6} step={0.1} value={a} set={setA} text={`${de(a, 1)} V`} />
    <Slider name="Kathode" min={-6} max={6} step={0.1} value={b} set={setB} text={`${de(b, 1)} V`} />
    <p class="sum">{de(a, 1)} V − ({de(b, 1)} V) = {de(u, 1)} V, nötig sind etwa {de(need, 1)} V: <b>{on ? 'Sie leitet.' : u < 0 ? 'Sie sperrt, falsch herum gepolt.' : 'Sie sperrt, die Spannung reicht nicht.'}</b></p>
  </Box>;
}
export function Transistor() {
  const [k, set] = useState<'npn' | 'pnp'>('npn'), [b, setB] = useState(0.2), beta = 100, on = Math.abs(b) >= 0.6, i = on ? Math.min(0.5, (Math.abs(b) - 0.55) * 1) : 0;
  return <Box title="Ein kleiner Strom steuert einen großen">
    <Pick label="Typ" of={[['npn', 'NPN'], ['pnp', 'PNP']]} value={k} set={set} />
    <svg class={`wires ${on ? 'live' : ''}`} viewBox="0 0 220 120" role="img" aria-label={`${k.toUpperCase()}-Transistor ${on ? 'leitet' : 'sperrt'}`}><circle cx="110" cy="60" r="30" /><path d="M20 60h75M95 42v36M95 52l30-20v-26M95 68l30 20v26" /><path class="fill" d={k === 'npn' ? 'M121 85l-10-2 5-7z' : 'M98 70l10 2-5 7z'} /><text x="150" y="16">Kollektor</text><text x="148" y="112">Emitter</text><text x="45" y="52">Basis</text></svg>
    <Slider name={k === 'npn' ? 'Basis über Emitter' : 'Basis unter Emitter'} min={0} max={1} step={0.05} value={b} set={setB} text={`${k === 'npn' ? '+' : '−'}${de(b)} V`} />
    <p class="sum">{on ? <>Basisstrom {si(i / 1000, 'A')}, Kollektorstrom <b>{si((i / 1000) * beta, 'A')}</b>: hundertmal so viel. Durch den Emitter fließen beide zusammen.</> : <>Unter 0,6 V <b>sperrt</b> der Transistor, es fließt kein Kollektorstrom.</>}</p>
    <p class="muted"><small>Vereinfachtes Modell mit Stromverstärkung 100. {k === 'npn' ? 'NPN: Kollektor am höchsten, dann Basis, dann Emitter.' : 'PNP: Emitter am höchsten, dann Basis, dann Kollektor.'}</small></p>
  </Box>;
}
export function Zener() {
  const [u, setU] = useState(13.8), [r, setR] = useState(290), uz = 5, i = Math.max(0, (u - uz) / r), out = u < uz ? u : uz;
  return <Box title="Z-Diode hält die Spannung fest">
    <svg class="wires" viewBox="0 0 220 100" role="img" aria-label="Vorwiderstand und Z-Diode"><path d="M10 25h50M100 25h110M10 85h200M145 25v18M145 65v20" /><rect x="60" y="19" width="40" height="12" /><path class="fill" d="M133 65h24l-12-20z" /><path d="M131 45h28l5 5M131 45l-5-5" /><text x="80" y="14">Rv</text><text x="185" y="60">{de(out, 1)} V</text><text x="28" y="60">{de(u, 1)} V</text></svg>
    <Slider name="Eingang" min={3} max={16} step={0.1} value={u} set={setU} text={`${de(u, 1)} V`} />
    <Slider name="Vorwiderstand" min={50} max={600} step={5} value={r} set={setR} text={`${r} Ω`} />
    <p class="sum">Ausgang: <b>{de(out, 1)} V</b>. {u > uz ? <>Am Widerstand bleiben {de(u - uz, 1)} V, durch die Z-Diode fließen <b>{si(i, 'A')}</b>, sie wird mit {si(i * uz, 'W')} warm.</> : 'Zu wenig Eingangsspannung: Die Z-Diode sperrt und kann nicht regeln.'}</p>
  </Box>;
}
type F = 'tief' | 'hoch' | 'band' | 'sperr';
/** Power that passes a simple filter of third order, 0 to 1. `f` and `at` in the same unit. */
export const passes = (k: F, f: number, at: number, wide = 0.15) => { const n = 6; if (k === 'tief') return 1 / (1 + (f / at) ** n); if (k === 'hoch') return 1 / (1 + (at / f) ** n); const x = (f / at - at / f) / (2 * wide), b = 1 / (1 + x ** 4); return k === 'band' ? b : 1 - b; };
export function Filter({ start = 'tief', harmonics = false }: { start?: F; harmonics?: boolean }) {
  const [k, set] = useState<F>(start), [at, setAt] = useState(harmonics ? 60 : 12), lines = harmonics ? [[7.1, 1, 'Nutzsignal'], [14.2, 0.55, '2.'], [21.3, 0.45, '3.'], [28.4, 0.3, '4.'], [35.5, 0.25, '5.']] as [number, number, string][] : [3.6, 7.1, 14.2, 21.2, 28.5].map((f) => [f, 0.8, `${de(f, 1)}`] as [number, number, string]);
  const harm = lines.slice(1).reduce((s, [f, a]) => s + a * passes(k, f, at), 0), keep = passes(k, lines[0][0], at);
  return <Box title={harmonics ? 'Aufgabe: Oberwellen weg, Nutzsignal behalten' : 'Welches Filter lässt was durch?'}>
    <Pick label="Filter" of={[['tief', 'Tiefpass'], ['hoch', 'Hochpass'], ['band', 'Bandpass'], ['sperr', 'Bandsperre']]} value={k} set={set} />
    <Plot height={170} label="Signale vor und hinter dem Filter" draw={(g, w, h, c) => { const x = (f: number) => (f / 40) * w, y0 = h - 20; g.strokeStyle = c.line; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); for (const [f, a, n] of lines) { g.lineWidth = 8; g.strokeStyle = c.line; g.beginPath(); g.moveTo(x(f), y0); g.lineTo(x(f), y0 - a * (h - 50)); g.stroke(); g.strokeStyle = harmonics && f > 8 ? c.bad : c.live; g.beginPath(); g.moveTo(x(f), y0); g.lineTo(x(f), y0 - a * passes(k, f, at) * (h - 50)); g.stroke(); g.fillStyle = c.muted; g.textAlign = 'center'; g.fillText(n, Math.max(30, x(f)), h - 5); g.textAlign = 'left'; } g.lineWidth = 2; curve(g, w, (p) => y0 - passes(k, Math.max(0.05, (p / w) * 40), at) * (h - 40), c.accent); }} />
    <Slider name={k === 'tief' || k === 'hoch' ? 'Grenzfrequenz' : 'Mittenfrequenz'} min={2} max={harmonics ? 60 : 38} step={0.5} value={at} set={setAt} text={`${de(at, 1)} MHz`} />
    <p class="sum" role="status">{harmonics ? (keep > 0.8 && harm < 0.1 ? <><b>✓ Sauber!</b> Nur noch das Nutzsignal auf 7,1 MHz geht zur Antenne.</> : keep <= 0.8 ? 'Das Nutzsignal wird mit geschwächt.' : 'Es kommen noch Oberwellen durch.') : { tief: 'Tiefpass: Alles unter der Grenze kommt durch, darüber wird es gedämpft.', hoch: 'Hochpass: Alles über der Grenze kommt durch.', band: 'Bandpass: Nur ein Bereich kommt durch.', sperr: 'Bandsperre (Notch): Nur ein Bereich wird entfernt.' }[k]}</p>
  </Box>;
}
export const resonant = (uH: number, pF: number) => 1 / (2 * Math.PI * Math.sqrt(uH * 1e-6 * pF * 1e-12)) / 1e6;
export function Resonance({ start = 'reihe', quality = false }: { start?: 'reihe' | 'par'; quality?: boolean }) {
  const [k, set] = useState<'reihe' | 'par'>(start), [l, setL] = useState(5), [c0, setC] = useState(100), [q, setQ] = useState(20), f0 = resonant(l, c0);
  return <Box title="Schwingkreis abstimmen">
    <Pick label="Schaltung" of={[['reihe', 'in Reihe'], ['par', 'parallel']]} value={k} set={set} />
    <Plot height={150} label={`Resonanz bei ${de(f0)} Megahertz`} draw={(g, w, h, c) => { const y0 = h - 18, x = (f: number) => (f / 30) * w; g.strokeStyle = c.line; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); g.lineWidth = 2; curve(g, w, (p) => { const f = Math.max(0.05, (p / w) * 30), d = q * (f / f0 - f0 / f), z = Math.sqrt(1 + d * d); return y0 - (k === 'reihe' ? Math.min(1, z / 25) : 1 / z) * (h - 34); }, c.live); g.setLineDash([4, 4]); g.lineWidth = 1; g.strokeStyle = c.accent; g.beginPath(); g.moveTo(x(f0), 0); g.lineTo(x(f0), y0); g.stroke(); g.setLineDash([]); g.fillStyle = c.muted; g.fillText('Impedanz Z', 4, 12); g.fillText('30 MHz', w - 46, h - 4); }} />
    <Slider name="Spule L" min={0.5} max={20} step={0.5} value={l} set={setL} text={`${de(l)} µH`} />
    <Slider name="Kondensator C" min={10} max={500} step={5} value={c0} set={setC} text={`${c0} pF`} />
    {quality && <Slider name="Güte Q" min={5} max={100} value={q} set={setQ} text={`${q}`} />}
    <p class="sum">Resonanz: <b>{de(f0)} MHz</b>. {k === 'reihe' ? 'In Reihe ist der Widerstand dort am kleinsten: Er saugt diese Frequenz ab (Saugkreis).' : 'Parallel ist der Widerstand dort am größten: Er sperrt diese Frequenz (Sperrkreis).'}{quality && <> Bandbreite B = f ÷ Q = <b>{si((f0 * 1e6) / q, 'Hz')}</b>.</>}</p>
  </Box>;
}
export function Mixer({ image = false }: { image?: boolean }) {
  const [a, setA] = useState(image ? 28.5 : 28), [b, setB] = useState(image ? 39.2 : 38.7), zf = Math.abs(a - b), im = 2 * b - a;
  return <Box title={image ? 'Mischer und Spiegelfrequenz' : 'Mischer: Summe und Differenz'}>
    <Plot height={110} label={`Mischprodukte ${de(zf)} und ${de(a + b)} Megahertz`} draw={(g, w, h, c) => { const top = 110, x = (f: number) => (f / top) * (w - 20) + 10, y0 = h - 18; g.strokeStyle = c.line; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); const bar = (f: number, n: string, col: string, k = 1) => { g.lineWidth = 4; g.strokeStyle = col; g.beginPath(); g.moveTo(x(f), y0); g.lineTo(x(f), y0 - (h - 44) * k); g.stroke(); g.fillStyle = col; g.textAlign = 'center'; g.fillText(n, x(f), y0 - (h - 44) * k - 5); }; bar(a, 'f1', c.accent); bar(b, image ? 'Osz' : 'f2', c.muted, 0.8); bar(zf, image ? 'ZF' : '−', c.live, 0.9); if (!image) bar(a + b, '+', c.live, 0.9); else if (im > 0 && im < top) bar(im, 'Spiegel', c.bad, 0.55); g.textAlign = 'left'; }} />
    <Slider name={image ? 'Empfang' : 'Frequenz 1'} min={1} max={50} step={0.1} value={a} set={setA} text={`${de(a, 1)} MHz`} />
    <Slider name={image ? 'Oszillator' : 'Frequenz 2'} min={1} max={60} step={0.1} value={b} set={setB} text={`${de(b, 1)} MHz`} />
    <p class="sum">{image ? <>ZF = Abstand = <b>{de(zf)} MHz</b>. Genauso weit auf der anderen Seite des Oszillators liegt die Spiegelfrequenz: <b>{im > 0 ? `${de(im)} MHz` : 'keine'}</b>. Sie wird genauso empfangen, wenn kein Filter davor sitzt.</> : <>Differenz <b>{de(zf)} MHz</b>, Summe <b>{de(a + b)} MHz</b></>}</p>
  </Box>;
}

// --- Signals --------------------------------------------------------------------------------------------------------
export function Keying({ start = 'ask', phase = false }: { start?: 'ask' | 'fsk' | 'psk'; phase?: boolean }) {
  const [k, set] = useState(start), [bits, setBits] = useState([1, 0, 1, 1, 0, 0, 1, 0]);
  return <Box title="Bits auf einen Träger legen">
    <Pick label="Umtastung" of={([['ask', 'ASK: Stärke'], ['fsk', 'FSK: Frequenz'], ['psk', 'PSK: Phase']] as const).filter(([x]) => phase || x !== 'psk')} value={k} set={set} />
    <Plot height={90} label="Träger" draw={(g, w, h, c) => { const n = bits.length; let p = 0; g.lineWidth = 2; g.strokeStyle = c.live; g.beginPath(); for (let x = 0; x <= w; x += 0.5) { const i = Math.min(n - 1, Math.floor((x / w) * n)), b = bits[i], cycles = k === 'fsk' ? (b ? 7 : 4) : 5; p += (cycles * n * 0.5 * 2 * Math.PI) / w; const y = h / 2 - Math.sin(p + (k === 'psk' && b ? Math.PI : 0)) * h * 0.4 * (k === 'ask' ? (b ? 1 : 0.15) : 1); if (x) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke(); }} />
    <div class="bits">{bits.map((b, i) => <button key={i} aria-pressed={!!b} aria-label={`Bit ${i + 1}`} onClick={() => setBits(bits.map((x, j) => (j === i ? 1 - x : x)))}>{b}</button>)}</div>
    <p class="sum">{{ ask: 'Amplitudenumtastung: Die Höhe wechselt, die Frequenz bleibt.', fsk: 'Frequenzumtastung: Die Höhe bleibt, die Schwingungen werden enger und weiter.', psk: 'Phasenumtastung: Höhe und Frequenz bleiben, die Welle springt um eine halbe Schwingung.' }[k]}</p>
  </Box>;
}
export function Binary() {
  const [bits, set] = useState([1, 0, 0, 0, 1, 1, 1, 0]), v = bits.reduce((s, b) => s * 2 + b, 0);
  return <Box title="Bits umlegen">
    <div class="bits wide">{bits.map((b, i) => <button key={i} aria-pressed={!!b} aria-label={`Stelle ${2 ** (7 - i)}`} onClick={() => set(bits.map((x, j) => (j === i ? 1 - x : x)))}><small>{2 ** (7 - i)}</small>{b}</button>)}</div>
    <p class="sum">{bits.map((b, i) => (b ? 2 ** (7 - i) : 0)).filter(Boolean).join(' + ') || '0'} = <b>{v}</b></p>
  </Box>;
}
export function Decibel({ field = false }: { field?: boolean }) {
  const [d, set] = useState(3), p = 10 ** (d / 10), parts: string[] = [];
  let left = Math.abs(d); while (left >= 10) { parts.push('10'); left -= 10; } while (left >= 3) { parts.push('2'); left -= 3; }
  return <Box title="Dezibel im Kopf">
    <Slider name="Pegel" min={-30} max={40} value={d} set={set} text={`${d > 0 ? '+' : ''}${d} dB`} />
    <div class="gauge"><i style={{ width: `${((d + 30) / 70) * 100}%` }} /></div>
    <p class="sum">Leistung <b>{p >= 1 ? `mal ${num(p, 3)}` : `durch ${num(1 / p, 3)}`}</b>{field && <>, Spannung {10 ** (d / 20) >= 1 ? `mal ${num(10 ** (d / 20), 3)}` : `durch ${num(10 ** (-d / 20), 3)}`}</>}. Aus 100 W werden {si(100 * p, 'W')}.{left === 0 && parts.length > 1 && <><br />Im Kopf: {d < 0 ? 'durch ' : ''}{parts.join(' · ')} = {parts.reduce((s, x) => s * Number(x), 1)}</>}</p>
    <p class="chips">{[-10, -3, 0, 3, 6, 10, 13, 20].map((x) => <button key={x} class="chip" onClick={() => set(x)}>{x > 0 ? '+' : ''}{x} dB</button>)}</p>
  </Box>;
}

// --- Antennas and the way of the waves ------------------------------------------------------------------------------
type Ant = 'dipol' | 'gp' | 'yagi' | 'iso';
/** Relative field strength by direction, seen from above for a dipole along the y axis and a beam towards +x. */
export const pattern = (k: Ant, a: number) => (k === 'dipol' ? Math.abs(Math.cos((Math.PI / 2) * Math.sin(a)) / Math.max(1e-6, Math.abs(Math.cos(a)))) : k === 'yagi' ? Math.max(0.06, Math.abs(Math.cos(a)) ** 2.2 * (Math.cos(a) > 0 ? 1 : 0.22)) : 1);
export function Pattern({ start = 'dipol' }: { start?: Ant }) {
  const [k, set] = useState<Ant>(start), [a, setA] = useState(0), r = pattern(k, (a * Math.PI) / 180);
  return <Box title="Wohin strahlt die Antenne?">
    <Pick label="Antenne" of={[['dipol', 'Halbwellendipol'], ['gp', 'Groundplane'], ['yagi', 'Yagi-Uda'], ['iso', 'Isotropstrahler']]} value={k} set={set} />
    <Plot height={210} label="Strahlungsdiagramm von oben" draw={(g, w, h, c) => { const m = w / 2, y0 = h / 2, R = h * 0.44; g.strokeStyle = c.line; for (const s of [0.33, 0.66, 1]) { g.beginPath(); g.arc(m, y0, R * s, 0, 7); g.stroke(); } g.lineWidth = 2.5; g.strokeStyle = c.live; g.beginPath(); for (let d = 0; d <= 360; d += 2) { const t = (d * Math.PI) / 180, p = pattern(k, t) * R; g.lineTo(m + Math.cos(t) * p, y0 - Math.sin(t) * p); } g.stroke(); g.strokeStyle = c.text; g.lineWidth = 3; g.beginPath(); if (k === 'dipol') { g.moveTo(m, y0 - 26); g.lineTo(m, y0 + 26); } else if (k === 'yagi') { for (const [x, l] of [[-16, 26], [0, 23], [14, 20], [28, 19]]) { g.moveTo(m + x, y0 - l); g.lineTo(m + x, y0 + l); } } else g.arc(m, y0, 3, 0, 7); g.stroke(); const t = (a * Math.PI) / 180; g.lineWidth = 1.5; g.strokeStyle = c.accent; g.beginPath(); g.moveTo(m, y0); g.lineTo(m + Math.cos(t) * R, y0 - Math.sin(t) * R); g.stroke(); }} />
    <Slider name="Richtung" min={0} max={360} step={5} value={a} set={setA} text={`${a}°`} />
    <p class="sum">In diese Richtung: <b>{de(r * 100, 0)} %</b> der größten Feldstärke. {{ dipol: 'Eine Acht: quer zum Draht viel, an den Enden fast nichts.', gp: 'Ein Kreis: rundum gleich.', yagi: 'Eine große Keule nach vorn, kleine nach hinten.', iso: 'Nur gedacht: in jede Richtung gleich, auch nach oben. Er dient zum Vergleichen (dBi).' }[k]}</p>
  </Box>;
}
export function Link({ guard = false }: { guard?: boolean }) {
  const [p, setP] = useState(100), [c, setC] = useState(1.5), [g, setG] = useState(7.5), d = g + 2.15 - c, e = p * 10 ** (d / 10);
  return <Box title={guard ? 'Sicherheitsabstand berechnen' : 'Vom Sender zur Strahlungsleistung'}>
    <Slider name="Sender" min={5} max={750} step={5} value={p} set={setP} text={`${p} W`} />
    <Slider name="Verlust im Kabel" min={0} max={10} step={0.5} value={c} set={setC} text={`${de(c, 1)} dB`} />
    <Slider name="Antennengewinn" min={0} max={18} step={0.5} value={g} set={setG} text={`${de(g, 1)} dBd`} />
    <p class="sum">{de(g, 1)} dBd = {de(g + 2.15)} dBi. Minus Kabel: {de(d)} dB, Faktor {num(10 ** (d / 10), 3)}.<br />EIRP = <b>{num(e, 3)} W</b> (ERP {num(e / 1.64, 3)} W){guard && <><br />Abstand für 28 V/m: √(30 · {num(e, 3)}) ÷ 28 = <b>{de(Math.sqrt(30 * e) / 28, 1)} m</b></>}</p>
    {guard && <p class="muted"><small>28 V/m ist der Grenzwert von 10 bis 400 MHz. Die Formel gilt nur im Fernfeld.</small></p>}
  </Box>;
}
export function Sky() {
  const [hour, setHour] = useState(12), [sun, setSun] = useState(60), high = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI)), muf = (7 + 0.05 * sun) + high * (8 + 0.14 * sun), luf = 1.5 + high * (4 + 0.02 * sun), bands: [string, number][] = [['160 m', 1.85], ['80 m', 3.6], ['40 m', 7.1], ['30 m', 10.1], ['20 m', 14.2], ['17 m', 18.1], ['15 m', 21.2], ['12 m', 24.9], ['10 m', 28.5]];
  return <Box title="Welches Band ist offen?">
    <div class="ladder">{bands.map(([n, f]) => <span key={n} class={f < luf ? 'low' : f > muf ? '' : 'may'}>{n}</span>)}</div>
    <Slider name="Uhrzeit" min={0} max={23} value={hour} set={setHour} text={`${hour} Uhr`} />
    <Slider name="Sonnenflecken" min={0} max={150} step={5} value={sun} set={setSun} text={`${sun}`} />
    <p class="sum">Weit geht es zwischen <b>LUF {de(luf, 1)} MHz</b> und <b>MUF {de(muf, 1)} MHz</b>. {high > 0.3 ? 'Am Tag schluckt die D-Region die tiefen Bänder.' : 'Nachts ist die D-Region weg: 80 m und 160 m öffnen sich, die hohen Bänder schließen.'}</p>
    <p class="muted"><small>Vereinfachtes Modell. Die wirklichen Werte misst SDRdeck unter „Ausbreitung“.</small></p>
  </Box>;
}
export function Sampling() {
  const [f, set] = useState(3), rate = 10, alias = Math.abs(f - Math.round(f / rate) * rate);
  return <Box title="Abtasten: schnell genug?">
    <Plot height={130} label={`Signal ${f} kHz, abgetastet mit ${rate} kHz`} draw={(g, w, h, c) => { const T = 1; g.lineWidth = 1.5; curve(g, w, (x) => h / 2 - Math.cos(2 * Math.PI * f * (x / w) * T) * h * 0.4, c.muted); g.lineWidth = 2.5; curve(g, w, (x) => h / 2 - Math.cos(2 * Math.PI * alias * (x / w) * T) * h * 0.4, f > rate / 2 ? c.bad : c.live); g.fillStyle = c.accent; for (let i = 0; i <= rate * T; i++) { const x = (i / (rate * T)) * w; g.beginPath(); g.arc(x, h / 2 - Math.cos(2 * Math.PI * f * (i / rate)) * h * 0.4, 4, 0, 7); g.fill(); } }} />
    <Slider name="Signal" min={0.5} max={12} step={0.5} value={f} set={set} text={`${de(f, 1)} kHz`} />
    <p class="sum">Abtastrate 10 kHz. {f < rate / 2 ? <>Mehr als zwei Punkte je Schwingung: Das Signal lässt sich <b>eindeutig</b> wiederherstellen.</> : f === rate / 2 ? 'Genau die Grenze: halbe Abtastrate.' : <>Zu schnell! Die Punkte passen auch zu <b>{de(alias, 1)} kHz</b>. Dieses falsche Signal heißt Alias.</>}</p>
  </Box>;
}
