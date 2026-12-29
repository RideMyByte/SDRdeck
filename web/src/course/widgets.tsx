// Models to play with. Each one shows a single thing, and what it shows is calculated, not drawn by hand.
import { RATE, received, samples, SIZE, spectrum, type Spectrum } from './voice';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { shuffle } from './question';

export const de = (v: number, digits = 2) => v.toLocaleString('de', { maximumFractionDigits: digits });
/** "0,69 m", "2,08 m", "1,5 kHz". */
export const si = (v: number, unit: string) => { const a = Math.abs(v), [f, p] = a >= 1e9 ? [1e9, 'G'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'k'] : a >= 1 || !a ? [1, ''] : a >= 1e-3 ? [1e-3, 'm'] : [1e-6, 'µ']; return `${Number((v / (f as number)).toPrecision(3)).toLocaleString('de')} ${p}${unit}`; };
const C = 299_792_458;

type Draw = (g: CanvasRenderingContext2D, w: number, h: number, color: Record<'text' | 'muted' | 'line' | 'accent' | 'live' | 'bad', string>, t: number) => void;
export function Plot({ draw, height = 160, moving = false, label }: { draw: Draw; height?: number; moving?: boolean; label: string }) {
  const el = useRef<HTMLCanvasElement>(null), now = useRef(draw);
  now.current = draw;
  const paint = (t = 0) => {
    const c = el.current; if (!c || !c.clientWidth) return;
    const d = Math.min(2, devicePixelRatio || 1), w = c.clientWidth;
    if (c.width !== Math.round(w * d)) { c.width = Math.round(w * d); c.height = height * d; }
    const g = c.getContext('2d')!, s = getComputedStyle(c), v = (n: string) => s.getPropertyValue(`--${n}`).trim();
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, height); g.font = '12px system-ui, sans-serif'; g.lineWidth = 1.5;
    now.current(g, w, height, { text: v('text'), muted: v('muted'), line: v('line'), accent: v('accent'), live: v('live'), bad: v('bad') }, t);
  };
  useEffect(() => { if (!moving || matchMedia('(prefers-reduced-motion: reduce)').matches) return paint(); let id = 0, before = 0; const f = (t: number) => { if (t - before > 40) { before = t; paint(t / 1000); } id = requestAnimationFrame(f); }; id = requestAnimationFrame(f); return () => cancelAnimationFrame(id); });
  useEffect(() => { const r = new ResizeObserver(() => paint()); r.observe(el.current!); return () => r.disconnect(); }, []);
  return <canvas ref={el} role="img" aria-label={label} style={{ height: `${height}px` }} />;
}
export const curve = (g: CanvasRenderingContext2D, w: number, f: (x: number) => number, color: string) => { g.strokeStyle = color; g.beginPath(); for (let x = 0; x <= w; x += 0.25) { const y = f(x); if (x) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke(); };
export function Slider({ name, value, set, min, max, step = 1, text }: { name: string; value: number; set: (v: number) => void; min: number; max: number; step?: number; text: string }) {
  return <label class="slider">{name}<input type="range" min={min} max={max} step={step} value={value} onInput={(e) => set(Number(e.currentTarget.value))} aria-valuetext={text} /><output>{text}</output></label>;
}
export const Box = ({ title, children }: { title: string; children: preact.ComponentChildren }) => <figure class="model"><figcaption>{title}</figcaption>{children}</figure>;
export const Pick = <T extends string>({ of: v, value, set, label }: { of: readonly (readonly [T, string])[]; value: T; set: (v: T) => void; label: string }) => <div class="chips" role="group" aria-label={label}>{v.map(([k, n]) => <button key={k} class="chip" aria-pressed={k === value} onClick={() => set(k)}>{n}</button>)}</div>;

// --- Sound ---------------------------------------------------------------------------------------------------------
let ctx: AudioContext | undefined;
let call: Promise<Spectrum> | undefined;
/** The spoken call in a loop, moved by `off` hertz or mirrored; it goes on at the same word while somebody turns the knob. */
function useVoice(off: number, mirrored: boolean) {
  const [on, set] = useState(false), [voice, setVoice] = useState<Spectrum | null>(null), begun = useRef(0);
  useEffect(() => {
    if (!on) return;
    ctx ??= new AudioContext(); void ctx.resume();
    begun.current = ctx.currentTime;
    call ??= fetch('sound/cq.wav').then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); }).then((b) => spectrum(samples(b)));
    call.then(setVoice, () => { call = undefined; set(false); });
  }, [on]);
  useEffect(() => {
    if (!on || !voice || !ctx) return;
    const b = ctx.createBuffer(1, SIZE, RATE), s = ctx.createBufferSource(), g = ctx.createGain(), now = ctx.currentTime;
    b.getChannelData(0).set(received(voice, off, mirrored));
    s.buffer = b; s.loop = true; g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(0.7, now + 0.03);
    s.connect(g).connect(ctx.destination); s.start(now, (now - begun.current) % (SIZE / RATE));
    return () => { const t = ctx!.currentTime; g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, 0.01); s.stop(t + 0.06); };
  }, [on, voice, off, mirrored]);
  return [on, set] as const;
}

// --- Waves ---------------------------------------------------------------------------------------------------------
export function Wave({ from = 144 }: { from?: number }) {
  const [lg, set] = useState(Math.log10(from)), f = Number((10 ** lg).toPrecision(4)), l = C / 1e6 / f;
  const name = l >= 100 ? 'so lang wie ein Fußballfeld' : l >= 30 ? 'so lang wie ein Wohnblock' : l >= 8 ? 'so lang wie ein Bus' : l >= 1.5 ? 'so lang wie ein Mensch groß ist' : l >= 0.4 ? 'so lang wie ein Arm' : 'so lang wie eine Hand';
  return <Box title="Frequenz und Wellenlänge gehören zusammen">
    <Plot moving label={`Welle mit ${de(l)} Meter Wellenlänge`} draw={(g, w, h, c, t) => { const px = Math.max(14, Math.min(w * 0.9, 60 * l ** 0.6)); curve(g, w, (x) => h / 2 - Math.sin(((x / px) - t * 0.7) * 2 * Math.PI) * h * 0.3, c.accent); g.strokeStyle = c.live; g.beginPath(); g.moveTo(8, h - 12); g.lineTo(8 + px, h - 12); g.moveTo(8, h - 17); g.lineTo(8, h - 7); g.moveTo(8 + px, h - 17); g.lineTo(8 + px, h - 7); g.stroke(); g.fillStyle = c.live; g.fillText('λ', 12 + px, h - 8); }} />
    <Slider name="Frequenz" min={0} max={3.2} step={0.005} value={lg} set={set} text={si(f * 1e6, 'Hz')} />
    <p class="chips">{[[3.6, '80 m'], [14.2, '20 m'], [28.5, '10 m'], [98, 'UKW'], [144, '2 m'], [433.5, '70 cm'], [1300, '23 cm']].map(([v, n]) => <button key={n} class="chip" onClick={() => set(Math.log10(v as number))}>{n}</button>)}</p>
    <p class="sum">300 ÷ {de(f, 3)} MHz ≈ <b>{de(300 / f, 2)} m</b>, etwa {name}</p>
  </Box>;
}
export function Swing() {
  const [a, setA] = useState(70), [f, setF] = useState(2);
  return <Box title="Eine Sinusschwingung auf dem Oszilloskop: eine Sekunde">
    <Plot label="Sinusschwingung" draw={(g, w, h, c) => { g.strokeStyle = c.line; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke(); const y = (a / 100) * h * 0.42; curve(g, w, (x) => h / 2 - Math.sin((x / w) * f * 2 * Math.PI) * y, c.accent); const p = w / f; g.strokeStyle = g.fillStyle = c.live; g.beginPath(); g.moveTo(p / 4, h / 2); g.lineTo(p / 4, h / 2 - y); g.stroke(); g.fillText('Amplitude', p / 4 + 5, h / 2 - y / 2); g.beginPath(); g.moveTo(1, h - 10); g.lineTo(p, h - 10); g.stroke(); g.fillText(`Periode ${de(1000 / f, 0)} ms`, 6, h - 15); }} />
    <Slider name="Amplitude" min={10} max={100} value={a} set={setA} text={`${a} %`} />
    <Slider name="Frequenz" min={1} max={10} value={f} set={setF} text={`${f} Hz`} />
    <p class="sum">{f} {f === 1 ? 'Schwingung' : 'Schwingungen'} pro Sekunde = <b>{f} Hz</b>. Eine Schwingung dauert 1 s ÷ {f} = {de(1 / f, 3)} s.</p>
  </Box>;
}

// --- Modulation ----------------------------------------------------------------------------------------------------
type Kind = 'cw' | 'am' | 'lsb' | 'usb' | 'fm';
/** Lines of the spectrum around the carrier, in hertz, for a voice of three tones. */
export function lines(kind: Kind, tones: number[], loud: number): [number, number][] {
  const a = loud / tones.length;
  if (kind === 'cw') return [[0, 1]];
  if (kind === 'am') return [[0, 1], ...tones.flatMap((f): [number, number][] => [[-f, a / 2], [f, a / 2]])];
  if (kind === 'lsb' || kind === 'usb') return tones.map((f): [number, number] => [kind === 'usb' ? f : -f, a]);
  // Frequency modulation: the phase is the sum of the voice, and its spectrum is calculated from that.
  const n = 480, base = 100, out: [number, number][] = [];
  const phase = Array.from({ length: n }, (_, i) => tones.reduce((s, f) => s + ((2500 * a) / f) * Math.sin((2 * Math.PI * f * i) / (n * base)), 0));
  for (let k = -80; k <= 80; k++) { let re = 0, im = 0; for (let i = 0; i < n; i++) { const p = phase[i] - (2 * Math.PI * k * i) / n; re += Math.cos(p); im += Math.sin(p); } const m = Math.hypot(re, im) / n; if (m > 0.01) out.push([k * base, m]); }
  return out;
}
const MOD: [Kind, string][] = [['cw', 'CW'], ['am', 'AM'], ['lsb', 'LSB'], ['usb', 'USB'], ['fm', 'FM']];
const MOD_SAYS: Record<Kind, string> = {
  cw: 'Nur der Träger, ein- und ausgeschaltet. Schmaler geht es nicht.', am: 'Träger in der Mitte, links und rechts dieselbe Sprache gespiegelt: unteres und oberes Seitenband.',
  lsb: 'Nur das untere Seitenband, kein Träger. Die Sprache liegt gespiegelt unter der Mitte.', usb: 'Nur das obere Seitenband, kein Träger. Die Sprache liegt über der Mitte.', fm: 'Die Höhe der Schwingung bleibt gleich, ihr Abstand ändert sich. Dafür wird es breit.',
};
export function Modulator({ start = 'am', only }: { start?: Kind; only?: Kind[] }) {
  const [kind, set] = useState<Kind>(start), [loud, setLoud] = useState(80), tones = [500, 1200, 2200], v = loud / 100;
  const voice = (t: number) => tones.reduce((s, f, i) => s + Math.sin(2 * Math.PI * f * t + i), 0) / 3;
  const key = (t: number) => (t * 1000) % 3 < 1 || ((t * 1000) % 3 > 1.6 && (t * 1000) % 3 < 2.6);
  const carrier = 9000, end = 0.006;
  const spec = useMemo(() => lines(kind, tones, v), [kind, loud]), width = kind === 'cw' ? 0 : Math.max(...spec.map((x) => x[0])) - Math.min(...spec.map((x) => x[0]));
  return <Box title="Modulationslabor">
    {only?.length !== 1 && <Pick label="Modulation" of={MOD.filter(([k]) => !only || only.includes(k))} value={kind} set={set} />}
    <p class="muted cap">Das sendet die Antenne (Zeit →)</p>
    <Plot height={110} label="Sendesignal über der Zeit" draw={(g, w, h, c) => {
      const env = (t: number) => (kind === 'am' ? (1 + v * voice(t)) / 2 : 1);
      let p = 0, before = 0;
      curve(g, w * 1, (x) => { const t = (x / w) * end; let y: number;
        if (kind === 'cw') y = key(t) ? Math.sin(2 * Math.PI * carrier * t) : 0;
        else if (kind === 'am') y = env(t) * Math.sin(2 * Math.PI * carrier * t);
        else if (kind === 'fm') { p += 2 * Math.PI * (carrier + 4500 * v * voice(t)) * (t - before); before = t; y = Math.sin(p); }
        else y = (v * tones.reduce((s, f) => s + Math.sin(2 * Math.PI * (carrier + (kind === 'usb' ? f : -f)) * t), 0)) / 3;
        return h / 2 - y * h * 0.45; }, c.accent);
      if (kind === 'am') { curve(g, w, (x) => h / 2 - env((x / w) * end) * h * 0.45, c.live); }
    }} />
    <p class="muted cap">So sieht es im Spektrum aus (Frequenz →)</p>
    <Plot height={120} label={`Spektrum: ${MOD_SAYS[kind]}`} draw={(g, w, h, c) => { const x = (f: number) => w / 2 + (f / 9000) * (w / 2), y0 = h - 20; g.strokeStyle = c.line; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); g.setLineDash([3, 4]); g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, y0); g.stroke(); g.setLineDash([]); g.fillStyle = c.muted; g.textAlign = 'center'; g.fillText('Trägerfrequenz', w / 2, h - 5); if (w > 420) { g.fillText('−6 kHz', x(-6000), h - 5); g.fillText('+6 kHz', x(6000), h - 5); } g.lineWidth = kind === 'fm' ? 2 : 4; for (const [f, a] of spec) { g.strokeStyle = f === 0 ? c.accent : c.live; g.beginPath(); g.moveTo(x(f), y0); g.lineTo(x(f), y0 - Math.max(2, a * (h - 30))); g.stroke(); } g.textAlign = 'left'; }} />
    {kind !== 'cw' && <Slider name="Lautstärke am Mikrofon" min={0} max={100} value={loud} set={setLoud} text={`${loud} %`} />}
    <p class="sum">{MOD_SAYS[kind]} {width > 0 && loud > 0 && <>Belegte Bandbreite hier: <b>etwa {de(width / 1000, 1)} kHz</b>.</>}</p>
  </Box>;
}
/** Find the carrier of an SSB station by ear. */
export function Clarify() {
  const [secret, setSecret] = useState(() => 120 + Math.round(Math.random() * 25) * 10), [dial, set] = useState(0), [wrong, setWrong] = useState(true), off = dial - secret, [on, play] = useVoice(off, wrong), good = !wrong && Math.abs(off) <= 20;
  return <Box title="Spiel: Mach die Stimme verständlich">
    <p>Die Station sendet in <b>LSB</b>. Du hörst einen CQ-Ruf. Stelle zuerst das Seitenband richtig ein und drehe dann am Abstimmknopf, bis die Stimme natürlich klingt.</p>
    <div class="chips"><button class="primary" aria-pressed={on} onClick={() => play(!on)}>{on ? '■ Ton aus' : '▶ Ton an'}</button><button class="chip" aria-pressed={wrong} onClick={() => setWrong(true)}>USB</button><button class="chip" aria-pressed={!wrong} onClick={() => setWrong(false)}>LSB</button></div>
    <Slider name="Abstimmknopf (VFO)" min={0} max={500} step={10} value={dial} set={set} text={`${dial} Hz`} />
    <p class="sum" role="status">{good ? <><b>Getroffen!</b> Alle Töne liegen wieder richtig zueinander. <button class="link" onClick={() => { setSecret(80 + Math.round(Math.random() * 36) * 10); setWrong(true); }}>Noch einmal</button></> : wrong ? 'Falsches Seitenband: Hohe und tiefe Töne sind vertauscht. Da hilft kein Drehen.' : off < -20 ? 'Zu tief, die Stimme klingt dumpf und verstimmt.' : 'Zu hoch, die Stimme klingt nach Micky Maus.'}</p>
  </Box>;
}
/** One tone in five pictures: which kind of signal is it? */
export function Guess() {
  const all: [string, string, string][] = [['Eine Linie, die an und aus geht', 'CW', 'cw'], ['Linie in der Mitte, links und rechts gespiegelte Flächen', 'AM', 'am'], ['Eine unruhige Fläche nur auf einer Seite, in Sprechpausen verschwindet sie', 'SSB', 'ssb'], ['Ein gleich starker Streifen, auch wenn niemand spricht', 'FM', 'fm'], ['Viele schmale Linien, die alle 15 Sekunden zusammen beginnen', 'FT8', 'ft8']];
  return <Sort title="Was siehst du im Wasserfall?" bins={all.map((x) => x[1])} items={all.map((x) => [x[0], x[1]])} />;
}

// --- Electricity ---------------------------------------------------------------------------------------------------
export function Ohm({ power = false }: { power?: boolean }) {
  const [u, setU] = useState(12), [r, setR] = useState(100), i = u / r;
  return <Box title={power ? 'Spannung, Strom und Leistung' : 'Das ohmsche Gesetz zum Anfassen'}>
    <Plot height={90} moving label="Ladungsträger fließen durch den Widerstand" draw={(g, w, h, c, t) => { g.strokeStyle = c.muted; g.strokeRect(24, 14, w - 48, h - 28); g.clearRect(w / 2 - 30, 4, 60, 20); g.strokeStyle = c.accent; g.strokeRect(w / 2 - 30, 6, 60, 16); g.fillStyle = c.text; g.fillText('R', w / 2 - 4, 18); const len = 2 * (w - 48 + h - 28), n = Math.round(len / 34); g.fillStyle = c.live; for (let k = 0; k < n; k++) { let p = ((k / n) * len + t * Math.min(160, 8 + i * 260)) % len; let x: number, y: number; if (p < w - 48) [x, y] = [24 + p, 14]; else if ((p -= w - 48) < h - 28) [x, y] = [w - 24, 14 + p]; else if ((p -= h - 28) < w - 48) [x, y] = [w - 24 - p, h - 14]; else [x, y] = [24, h - 14 - (p - (w - 48))]; if (y === 14 && Math.abs(x - w / 2) < 31) continue; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill(); } }} />
    <Slider name="Spannung U" min={1} max={24} step={0.5} value={u} set={setU} text={`${de(u)} V`} />
    <Slider name="Widerstand R" min={10} max={1000} step={10} value={r} set={setR} text={`${r} Ω`} />
    <p class="sum">I = U ÷ R = {de(u)} V ÷ {r} Ω = <b>{si(i, 'A')}</b>{power && <><br />P = U · I = {de(u)} V · {si(i, 'A')} = <b>{si(u * i, 'W')}</b></>}</p>
  </Box>;
}
const COLORS: [string, string, number, string?][] = [['schwarz', '#111', 0], ['braun', '#7a4320', 1, '±1 %'], ['rot', '#c92a2a', 2, '±2 %'], ['orange', '#f08020', 3], ['gelb', '#f2d02c', 4], ['grün', '#2f9e44', 5], ['blau', '#2563c4', 6], ['violett', '#8b3fc0', 7], ['grau', '#8a8f94', 8], ['weiß', '#fff', 9]];
const TOLERANCE: [string, string, string][] = [['gold', '#c9a227', '±5 %'], ['silber', '#b9bec4', '±10 %'], ['braun', '#7a4320', '±1 %']];
export const ringValue = (a: number, b: number, c: number) => (a * 10 + b) * 10 ** c;
export function Rings() {
  const [r, set] = useState([1, 0, 2]), [tol, setTol] = useState(0), v = ringValue(r[0], r[1], r[2]);
  const task = useMemo(() => [1200, 4700, 47000, 2700, 27000, 330, 560000, 1e6][Math.floor(Math.random() * 8)], []), [goal, setGoal] = useState(task);
  return <Box title="Widerstand mit vier Farbringen">
    <svg viewBox="0 0 300 80" role="img" aria-label={`Ringe: ${r.map((x) => COLORS[x][0]).join(', ')}, ${TOLERANCE[tol][0]}`}><path d="M0 40h300" stroke="#999" stroke-width="5" /><rect x="50" y="12" width="200" height="56" rx="18" fill="#e3cfa4" />{r.map((x, i) => <rect key={i} x={82 + i * 34} y="12" width="16" height="56" fill={COLORS[x][1]} />)}<rect x="208" y="12" width="16" height="56" fill={TOLERANCE[tol][1]} /></svg>
    {['1. Ring: erste Ziffer', '2. Ring: zweite Ziffer', '3. Ring: Anzahl der Nullen'].map((n, i) => <label key={n} class="slider">{n}<select value={r[i]} onChange={(e) => set(r.map((x, k) => (k === i ? Number(e.currentTarget.value) : x)))}>{COLORS.filter((c) => i < 2 || c[2] < 8).map((c) => <option key={c[0]} value={c[2]}>{c[0]} = {i === 2 ? `× ${(10 ** c[2]).toLocaleString('de')}` : c[2]}</option>)}</select></label>)}
    <label class="slider">4. Ring: Toleranz<select value={tol} onChange={(e) => setTol(Number(e.currentTarget.value))}>{TOLERANCE.map((t, i) => <option key={t[0]} value={i}>{t[0]} = {t[2]}</option>)}</select></label>
    <p class="sum">{r[0]} {r[1]} und {r[2]} {r[2] === 1 ? 'Null' : 'Nullen'} = <b>{si(v, 'Ω')}</b>, {TOLERANCE[tol][2]}</p>
    <p role="status">{v === goal ? <><b>✓ Stimmt!</b> <button class="link" onClick={() => setGoal([1500, 220, 68000, 10000, 3900, 820, 47000][Math.floor(Math.random() * 7)])}>Nächster Wert</button></> : <>Aufgabe: Stelle <b>{si(goal, 'Ω')}</b> ein.</>}</p>
  </Box>;
}
export function Prefix() {
  const make = () => { const v = ([[4.2, 'V'], [0.042, 'A'], [0.01, 'W'], [1, 'W'], [145.5e6, 'Hz'], [0.25, 'A'], [3.7e6, 'Hz'], [0.0205, 'V']] as [number, string][])[Math.floor(Math.random() * 8)], p = v[0] >= 1e5 ? ([['k', 1e3], ['M', 1e6]] as const) : ([['m', 1e-3], ['', 1]] as const), a = Math.floor(Math.random() * 2); return { v: v[0], u: v[1], from: p[a], to: p[1 - a] }; };
  const [q, set] = useState(make), [text, setText] = useState(''), value = Number(text.replace(/\./g, '').replace(',', '.')), right = q.v / q.to[1], ok = text !== '' && Math.abs(value - right) < Math.abs(right) * 1e-6, plain = (v: number) => Number(v.toPrecision(8)).toLocaleString('de', { maximumFractionDigits: 9 });
  return <Box title="Komma schieben">
    <p>Schreibe um: <b>{plain(q.v / q.from[1])} {q.from[0]}{q.u}</b> = <input class="short" inputMode="decimal" aria-label={`Wert in ${q.to[0]}${q.u}`} value={text} onInput={(e) => setText(e.currentTarget.value)} /> <b>{q.to[0]}{q.u}</b></p>
    <p role="status">{ok ? <><b>✓ Stimmt!</b> <button class="link" onClick={() => { set(make()); setText(''); }}>Nächste Aufgabe</button></> : text ? <span class="muted">Noch nicht. Tipp: {q.from[1] > q.to[1] ? 'Die Einheit wird kleiner, also wird die Zahl 1000-mal größer.' : 'Die Einheit wird größer, also wird die Zahl 1000-mal kleiner.'}</span> : <span class="muted">Von Vorsilbe zu Vorsilbe (m, –, k, M, G) wandert das Komma drei Stellen.</span>}</p>
  </Box>;
}

// --- Antennas and propagation --------------------------------------------------------------------------------------
export function Dipole() {
  const target = 145, [mm, set] = useState(1080), f = (C / 2 / (mm / 1000) / 1e6) * 0.95, off = f - target, swr = Math.min(10, 1 + Math.abs(off) * 0.35);
  return <Box title="Dipol für 145 MHz zuschneiden">
    <Plot height={150} label={`Resonanz bei ${de(f, 1)} MHz`} draw={(g, w, h, c) => { const len = (mm / 1300) * w * 0.9, m = w / 2; g.strokeStyle = c.accent; g.lineWidth = 4; g.beginPath(); g.moveTo(m - len / 2, 20); g.lineTo(m - 5, 20); g.moveTo(m + 5, 20); g.lineTo(m + len / 2, 20); g.stroke(); g.lineWidth = 1.5; g.strokeStyle = c.muted; g.beginPath(); g.moveTo(m - 5, 20); g.lineTo(m - 5, 45); g.moveTo(m + 5, 20); g.lineTo(m + 5, 45); g.stroke(); const x = (v: number) => ((v - 120) / 60) * w, y = (s: number) => h - 14 - (h - 70) * (1 - 1 / s); curve(g, w, (px) => { const v = 120 + (px / w) * 60; return y(1 + Math.abs(v - f) * 0.35) ; }, c.live); g.setLineDash([4, 4]); g.strokeStyle = c.accent; g.beginPath(); g.moveTo(x(target), 50); g.lineTo(x(target), h - 14); g.stroke(); g.setLineDash([]); g.fillStyle = c.muted; g.textAlign = 'center'; g.fillText('145 MHz', x(target), h - 2); g.textAlign = 'left'; g.fillText('SWR', 4, 60); }} />
    <Slider name="Länge" min={850} max={1200} step={1} value={mm} set={set} text={`${de(mm / 10, 1)} cm`} />
    <p class="sum">Resonant bei <b>{de(f, 1)} MHz</b>, SWR bei 145 MHz etwa <b>{de(swr, 1)}</b>. {Math.abs(off) < 0.5 ? 'Passt!' : off < 0 ? 'Zu tief: beide Enden gleichmäßig kürzen.' : 'Zu hoch: beide Enden gleichmäßig verlängern.'}</p>
    <p class="muted"><small>Vereinfachtes Modell: Ein echter Draht ist etwa 5 % kürzer als die halbe Wellenlänge, der Verlauf des SWR ist angenähert.</small></p>
  </Box>;
}
export const reflected = (s: number) => ((s - 1) / (s + 1)) ** 2;
export function Swr() {
  const [s, set] = useState(3), r = reflected(s), k = Math.sqrt(r);
  return <Box title="Was am Ende des Kabels zurückkommt">
    <Plot moving height={130} label={`Stehwelle mit SWR ${de(s, 1)}`} draw={(g, w, h, c, t) => { const l = w / 2.5, a = h * 0.22; curve(g, w, (x) => h / 2 - a * (Math.sin(2 * Math.PI * (x / l - t)) + k * Math.sin(2 * Math.PI * (-x / l - t))), c.accent); for (const e of [1, -1]) curve(g, w, (x) => h / 2 - e * a * Math.sqrt(1 + k * k + 2 * k * Math.cos((4 * Math.PI * x) / l + Math.PI * 2)), c.muted); }} />
    <Slider name="SWR" min={1} max={10} step={0.1} value={s} set={set} text={de(s, 1)} />
    <p class="sum">{s === 1 ? <><b>Perfekt angepasst:</b> Die ganze Leistung geht zur Antenne.</> : <>Von 100 W kommen <b>{de(r * 100, 0)} W</b> zurück. {s < 2 ? 'Unkritisch.' : s < 3 ? 'Die Antenne sollte besser abgestimmt werden.' : 'Schlecht angepasst: Das kann die Endstufe beschädigen.'}</>}</p>
  </Box>;
}
export function Polarisation() {
  const [d, set] = useState(90), k = Math.cos((d * Math.PI) / 180) ** 2;
  return <Box title="Verdrehte Antennen">
    <Plot height={120} label={`Antennen um ${d} Grad verdreht`} draw={(g, w, h, c) => { const rod = (x: number, a: number, col: string) => { g.strokeStyle = col; g.lineWidth = 5; g.beginPath(); g.moveTo(x - Math.sin(a) * 45, h / 2 - Math.cos(a) * 45); g.lineTo(x + Math.sin(a) * 45, h / 2 + Math.cos(a) * 45); g.stroke(); }; rod(w * 0.2, 0, c.accent); rod(w * 0.8, (d * Math.PI) / 180, c.live); g.lineWidth = 1.5; curve(g, w, (x) => (x < w * 0.25 || x > w * 0.75 ? NaN : h / 2 - Math.sin(x / 9) * 22), c.muted); g.fillStyle = c.muted; g.fillText('Sender', w * 0.2 + 10, h - 6); g.fillText('Empfänger', w * 0.8 - 80, h - 6); }} />
    <Slider name="Verdrehung" min={0} max={90} value={d} set={set} text={`${d}°`} />
    <p class="sum">Es kommen <b>{de(k * 100, 0)} %</b> der möglichen Leistung an. {d === 90 ? 'In der Wirklichkeit bleibt durch Spiegelungen ein kleiner Rest.' : d === 0 ? 'Beide gleich ausgerichtet: ideal.' : ''}</p>
  </Box>;
}
/** Radio horizon in kilometres for two heights in metres: 15 % further than the eye sees. */
export const horizon = (a: number, b: number) => 3.57 * 1.15 * (Math.sqrt(a) + Math.sqrt(b));
export function Horizon() {
  const [a, setA] = useState(2), [b, setB] = useState(2), d = horizon(a, b);
  return <Box title="Wie weit reicht UKW?">
    <Plot height={130} label={`Reichweite ${de(d, 0)} Kilometer`} draw={(g, w, h, c) => { const top = (x: number) => h * 0.55 + ((x - w / 2) / w) ** 2 * h * 0.9, y = (m: number) => 8 + Math.sqrt(m) * 3.4; g.fillStyle = c.line; g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w; x++) g.lineTo(x, top(x)); g.lineTo(w, h); g.fill(); const mast = (x: number, m: number, col: string) => { g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.moveTo(x, top(x)); g.lineTo(x, top(x) - y(m)); g.stroke(); return top(x) - y(m); }; const x1 = w * 0.18, x2 = w * 0.82, y1 = mast(x1, a, c.accent), y2 = mast(x2, b, c.live); g.setLineDash([5, 5]); g.strokeStyle = c.muted; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x1, y1); g.quadraticCurveTo(w / 2, Math.min(y1, y2, h * 0.5) - 6, x2, y2); g.stroke(); g.setLineDash([]); }} />
    <Slider name="Deine Antenne" min={2} max={500} value={a} set={setA} text={`${a} m hoch`} />
    <Slider name="Andere Antenne" min={2} max={500} value={b} set={setB} text={`${b} m hoch`} />
    <p class="sum">Sichtweite {de(d / 1.15, 0)} km, Funkhorizont 15 % weiter: <b>etwa {de(d, 0)} km</b>. {a < 5 && b < 5 ? 'Zwei Handfunkgeräte auf flachem Land.' : a > 200 || b > 200 ? 'Darum stehen Relais auf Bergen.' : ''}</p>
  </Box>;
}
/** Simplified: a layer 300 km up that reflects steep waves only below its critical frequency. Kilometres. */
export function skip(f: number, day: boolean): number | null { const critical = day ? 8 : 3.5, k = f / critical; if (k <= 1) return 0; if (k > 3.4) return null; return 2 * 300 * Math.sqrt(k * k - 1); }
export function Hop() {
  const [f, set] = useState(14.2), [day, setDay] = useState(true), s = skip(f, day), ground = 100 / Math.sqrt(f / 3), far = day && f < 5 ? Math.max(ground, 120 * f * f) : 3000;
  return <Box title="Kurzwelle springt">
    <Pick label="Tageszeit" of={[['d', 'Tag'], ['n', 'Nacht']]} value={day ? 'd' : 'n'} set={(v) => setDay(v === 'd')} />
    <Plot height={150} label={s === null ? 'Welle geht ins All' : `Tote Zone bis ${de(s, 0)} Kilometer`} draw={(g, w, h, c) => { const y0 = h - 22, yi = 22, x = (km: number) => 20 + (km / 2400) * (w - 40); g.strokeStyle = c.line; g.lineWidth = 2; g.beginPath(); g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); g.strokeStyle = c.live; g.setLineDash([6, 5]); g.beginPath(); g.moveTo(0, yi); g.lineTo(w, yi); g.stroke(); g.setLineDash([]); g.fillStyle = c.live; g.fillText('Ionosphäre', w - 74, yi - 6); g.fillStyle = c.accent; g.fillRect(x(0) - 3, y0 - 16, 6, 16); const beam = (km: number) => { g.beginPath(); g.moveTo(x(0), y0 - 14); g.lineTo(x(km / 2), yi); g.lineTo(x(km), y0); g.stroke(); }; g.strokeStyle = c.accent; if (s === null) { for (const k of [0.3, 0.7, 1.2]) { g.beginPath(); g.moveTo(x(0), y0 - 14); g.lineTo(x(0) + k * 160, 0); g.stroke(); } } else for (const km of [Math.max(60, s), s * 1.3 + 250, s * 1.6 + 500]) if (km < Math.min(2350, far)) beam(km); if (s !== null) { const a = x(Math.max(s, ground)), b = Math.min(w, x(far)); g.fillStyle = c.live; g.fillRect(a, y0 + 2, b - a, 5); g.fillText(far > 2400 ? 'Raumwelle, noch weiter →' : 'Raumwelle', Math.max(a + 4, x(ground) + (s > ground ? 70 : 4)), y0 + 19); } g.fillStyle = c.accent; g.fillRect(x(0), y0 + 2, x(ground) - x(0), 5); if (s && s > ground) { g.fillStyle = c.bad; g.fillRect(x(ground), y0 + 2, x(Math.min(2400, s)) - x(ground), 5); g.fillText('tote Zone', x(ground) + 4, y0 + 19); } }} />
    <Slider name="Frequenz" min={1.8} max={29} step={0.1} value={f} set={set} text={`${de(f, 1)} MHz`} />
    <p class="sum">{s === null ? <>Diese Frequenz geht <b>durch die Ionosphäre hindurch</b> ins All.</> : s <= ground ? <>Auch steile Strahlen kommen zurück: <b>keine tote Zone</b>. Boden- und Raumwelle gehen ineinander über, du wirst <b>lückenlos bis etwa {de(Math.round(far / 100) * 100, 0)} km</b> gehört.{far < 3000 && ' Weiter geht es am Tag nicht: Die D-Schicht schluckt tiefe Frequenzen.'}</> : <>Die Bodenwelle reicht etwa {de(ground, 0)} km, die erste Raumwelle landet bei etwa {de(s, 0)} km. Dazwischen hört dich <b>niemand</b>. Dahinter reicht ein Sprung bis etwa 3000 km.</>}</p>
    <p class="muted"><small>Vereinfachtes Modell mit einer Schicht. Wirkliche Werte ändern sich mit Sonne, Jahreszeit und Ort.</small></p>
  </Box>;
}
export function Eirp() {
  const [p, setP] = useState(5), [g, setG] = useState(2.6), e = p * 10 ** (g / 10);
  return <Box title="Darf Klasse N so senden? (2 m und 70 cm)">
    <Slider name="Sender" min={0.5} max={20} step={0.5} value={p} set={setP} text={`${de(p)} W`} />
    <Slider name="Antennengewinn" min={0} max={15} step={0.1} value={g} set={setG} text={`${de(g, 1)} dBi = Faktor ${de(10 ** (g / 10), 1)}`} />
    <div class={`gauge ${e > 10 ? 'over' : ''}`}><i style={{ width: `${Math.min(100, (e / 20) * 100)}%` }} /><b style={{ left: '50%' }}>10 W</b></div>
    <p class="sum">{de(p)} W × {de(10 ** (g / 10), 1)} = <b>{de(e, 1)} W EIRP</b>. {e > 10 ? 'Zu viel: Leistung verringern.' : 'Erlaubt.'}</p>
  </Box>;
}

// --- Operating -----------------------------------------------------------------------------------------------------
export const ALPHABET: Record<string, string> = { A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India', J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo', S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu', '/': 'Stroke' };
export const spell = (s: string): string => (/\/p$/i.test(s) ? `${spell(s.slice(0, -2))} Stroke portable` : letters(s));
const letters = (s: string) => [...s.toUpperCase()].filter((c) => /[A-Z\d/]/.test(c)).map((c) => ALPHABET[c] ?? c).join(' ');
export function Spell({ calls = [] }: { calls?: string[] }) {
  const pool = calls.length ? calls : ['DL1ABC', 'DO7XYZ', 'DN9QRS', 'OE3WVU', 'F5KLM', 'HB9TGE'];
  const [own, set] = useState(''), [at, setAt] = useState(0), [open, show] = useState(false), call = pool[at % pool.length];
  const speak = (s: string) => { if (!('speechSynthesis' in window)) return; speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(spell(s)); u.lang = 'en-GB'; u.rate = 0.85; speechSynthesis.speak(u); };
  return <Box title="Buchstabieren üben">
    <label class="slider">Dein Name oder Rufzeichen<input value={own} maxLength={16} placeholder="z. B. DN9ABC" onInput={(e) => set(e.currentTarget.value)} /></label>
    {own && <p class="sum">{spell(own)} <button class="link" onClick={() => speak(own)}>Anhören</button></p>}
    <p>Sprich laut: <b class="call">{call}</b>{calls.length > 0 && <small class="muted"> (hat deine Station empfangen)</small>}</p>
    <div class="chips"><button class="chip" onClick={() => show(!open)}>{open ? spell(call) : 'Auflösen'}</button><button class="chip" onClick={() => speak(call)}>Vorsprechen</button><button class="chip" onClick={() => { setAt(at + 1); show(false); }}>Nächstes ›</button></div>
  </Box>;
}
/** Face of an S-meter; above S9 one step is 10 dB. */
export const Face = ({ s, label }: { s: number; label: string }) => <svg viewBox="0 0 300 120" role="img" aria-label={label}><path d="M30 105A130 130 0 0 1 270 105" fill="none" stroke="var(--line)" stroke-width="3" />{[1, 3, 5, 7, 9, 11, 13, 15].map((x) => { const a = ((x - 8) / 7) * 1.05; return <text key={x} x={150 + Math.sin(a) * 118} y={128 - Math.cos(a) * 108} text-anchor="middle" fill={x > 9 ? 'var(--bad)' : 'var(--text)'} font-size="13">{x > 9 ? `+${(x - 9) * 10}` : x}</text>; })}<path d={`M150 118L${150 + Math.sin(((s - 8) / 7) * 1.05) * 96} ${118 - Math.cos(((s - 8) / 7) * 1.05) * 88}`} stroke="var(--accent)" stroke-width="3" /></svg>;
export function Report() {
  const [s, set] = useState(7), [r, setR] = useState(5), text = `${r}${Math.min(9, s)}${s > 9 ? ` + ${(s - 9) * 10} dB` : ''}`;
  return <Box title="S-Meter ablesen, Rapport geben">
    <Face s={s} label={`Zeiger auf ${s > 9 ? `S9 plus ${(s - 9) * 10} dB` : `S${s}`}`} />
    <Slider name="Zeiger" min={1} max={15} value={s} set={set} text={s > 9 ? `S9 + ${(s - 9) * 10} dB` : `S${s}`} />
    <Slider name="Verständlichkeit" min={1} max={5} value={r} set={setR} text={['nicht lesbar', 'zeitweise lesbar', 'mit Mühe lesbar', 'gut lesbar', 'einwandfrei'][r - 1]} />
    <p class="sum">Rapport in Telefonie: <b>{text}</b> (R {r}, S {Math.min(9, s)}{s > 9 ? ' und mehr' : ''}). Die dritte Zahl T für den Ton gibt es nur bei Telegrafie.</p>
  </Box>;
}
const COUNTRY: [RegExp, string][] = [[/^D[A-R]/, 'Deutschland'], [/^D[ST]/, 'Südkorea'], [/^D[U-Z]/, 'Philippinen'], [/^HB0/, 'Liechtenstein'], [/^HB/, 'Schweiz'], [/^OE/, 'Österreich'], [/^PA/, 'Niederlande'], [/^SM/, 'Schweden'], [/^4X/, 'Israel'], [/^F/, 'Frankreich'], [/^OZ/, 'Dänemark'], [/^ON/, 'Belgien'], [/^OK/, 'Tschechien'], [/^S[PQ]/, 'Polen'], [/^ZS/, 'Südafrika'], [/^EA/, 'Spanien'], [/^EI/, 'Irland'], [/^EK/, 'Armenien'], [/^E[MU]/, 'Ukraine oder Belarus'], [/^ES/, 'Estland'], [/^LX/, 'Luxemburg'], [/^LU/, 'Argentinien'], [/^ZL/, 'Neuseeland'], [/^VK/, 'Australien'], [/^VE/, 'Kanada'], [/^VU/, 'Indien'], [/^BY/, 'China'], [/^JA/, 'Japan'], [/^XE/, 'Mexiko'], [/^PY/, 'Brasilien'], [/^CE/, 'Chile'], [/^I/, 'Italien'], [/^[GM]/, 'Großbritannien'], [/^(A[A-L]|[KNW])/, 'USA']];
/** Table 1 of the plan: call signs with a suffix of two or three letters. */
const PLAN: [RegExp, string][] = [
  [/^DA0|^D[FKL]0/, 'Klubstation, Klasse A'], [/^DA7/, 'Klubstation, Klasse E'], [/^DA8/, 'Klubstation, Klasse N'], [/^DA4/, 'besondere experimentelle Studien, Klasse E'], [/^DA5/, 'besondere experimentelle Studien, Klasse A'], [/^DA6/, 'personengebunden, Klasse E'],
  [/^D[BM]0/, 'Relaisfunkstelle oder Funkbake, Klasse A'], [/^DO0/, 'Relaisfunkstelle oder Funkbake, Klasse E'], [/^DN0/, 'Klubstation, Klasse E (auslaufend)'], [/^DN[1-6]/, 'Ausbildungsrufzeichen, Klasse A (auslaufend bis Ende 2028)'], [/^DN[78]/, 'Ausbildungsrufzeichen, Klasse E (auslaufend bis Ende 2028)'],
  [/^DN9/, 'personengebunden, Klasse N'], [/^DO/, 'personengebunden, Klasse E'], [/^DP[01]/, 'exterritorialer Standort, Klasse A'], [/^DP2/, 'exterritorialer Standort, Klasse E'], [/^DP8/, 'exterritorialer Standort, Klasse N'], [/^DR/, 'Klubstation im Not- und Katastrophenschutz'],
  [/^D[BCDFGHJKLM]\d|^DA[12]/, 'personengebunden, Klasse A'],
];
/** What a call sign tells. German ones by the plan of the Bundesnetzagentur (order 15/2025). */
export function readCall(text: string): { parts: string[]; country?: string; kind?: string; extra?: string } | null {
  const [a, b = ''] = text.toUpperCase().trim().split('/'), m = /^(\d?[A-Z]{1,2})(\d+)([A-Z\d]*[A-Z])$/.exec(a);
  if (!m) return null;
  const [, p, d, s] = m, country = COUNTRY.find(([r]) => r.test(a))?.[1];
  let kind: string | undefined;
  if (country === 'Deutschland' && d.length === 1) kind = s.length === 1 ? 'Klubstation mit einbuchstabigem Suffix' : PLAN.find(([r]) => r.test(p + d))?.[1];
  const Z: Record<string, string> = { M: 'mobil: im Fahrzeug oder auf Binnengewässern', MM: 'an Bord eines Schiffes auf See', AM: 'an Bord eines Luftfahrzeugs', P: 'tragbar oder vorübergehend ortsfest', T: 'Ausbildungsfunkbetrieb', TRAINEE: 'Ausbildungsfunkbetrieb', R: 'Remote-Betrieb', REMOTE: 'Remote-Betrieb' };
  return { parts: [p, d, s], country, kind, extra: b ? Z[b] : undefined };
}
export function CallReader({ calls = [] }: { calls?: string[] }) {
  const [text, set] = useState('DL0ABC/p'), c = readCall(text);
  return <Box title="Rufzeichen lesen">
    <label class="slider">Rufzeichen<input value={text} maxLength={16} spellcheck={false} onInput={(e) => set(e.currentTarget.value)} /></label>
    <p class="chips">{[...new Set([...calls.slice(0, 4), 'DN9ABC', 'DO5XY', 'DL0ABC/p', 'DB0XYZ', 'DP0GVN', 'HB9TT/am'])].slice(0, 9).map((x) => <button key={x} class="chip" onClick={() => set(x)}>{x}</button>)}</p>
    {c ? <><div class="cut">{c.parts.map((x, i) => <span key={i}><b>{x}</b><small>{['Präfix', 'Ziffer', 'Suffix'][i]}</small></span>)}</div><p class="sum">{c.country ?? 'Land nicht in dieser kleinen Liste'}{c.kind && <>, <b>{c.kind}</b></>}{c.extra && <><br />Zusatz: {c.extra}</>}</p></> : <p class="muted">Das sieht noch nicht wie ein Rufzeichen aus.</p>}
  </Box>;
}
type Right = { from: number; to: number; name: string; a: string; e: string; n: string; status: string };
/** Annex 1 of the AFuV up to 13 cm: megahertz and the largest power by class. */
export const RIGHTS: Right[] = [
  { from: 1.81, to: 2, name: '160 m', a: '750 W, ab 1,85 MHz 75 W, ab 1,89 MHz 10 W', e: '100 W, ab 1,85 MHz 75 W, ab 1,89 MHz 10 W', n: '', status: 'P, oben S' }, { from: 3.5, to: 3.8, name: '80 m', a: '750 W', e: '100 W', n: '', status: 'P' },
  { from: 7, to: 7.2, name: '40 m', a: '750 W', e: '', n: '', status: 'P' }, { from: 10.1, to: 10.15, name: '30 m', a: '150 W', e: '', n: '', status: 'S' }, { from: 14, to: 14.35, name: '20 m', a: '750 W', e: '', n: '', status: 'P' },
  { from: 18.068, to: 18.168, name: '17 m', a: '750 W', e: '', n: '', status: 'P' }, { from: 21, to: 21.45, name: '15 m', a: '750 W', e: '100 W', n: '', status: 'P' }, { from: 24.89, to: 24.99, name: '12 m', a: '750 W', e: '', n: '', status: 'P' },
  { from: 28, to: 29.7, name: '10 m', a: '750 W', e: '100 W', n: '10 W ERP', status: 'P' }, { from: 50, to: 52, name: '6 m', a: '750 W, ab 50,4 MHz 25 W', e: '', n: '', status: 'S' }, { from: 144, to: 146, name: '2 m', a: '750 W', e: '75 W', n: '10 W EIRP', status: 'P' },
  { from: 430, to: 440, name: '70 cm', a: '750 W', e: '75 W', n: '10 W EIRP', status: 'P' }, { from: 1240, to: 1300, name: '23 cm', a: '750 W, von 1247 bis 1263 MHz 5 W EIRP', e: '75 W', n: '', status: 'S' }, { from: 2320, to: 2450, name: '13 cm', a: '75 W', e: '5 W', n: '', status: 'S' },
];
export function Bands() {
  const [k, set] = useState<'n' | 'e' | 'a'>('n'), [at, setAt] = useState('2 m'), b = RIGHTS.find((x) => x.name === at)!, own = b[k];
  return <Box title="Wer darf wo wie stark?">
    <Pick label="Klasse" of={[['n', 'Klasse N'], ['e', 'Klasse E'], ['a', 'Klasse A']]} value={k} set={set} />
    <div class="ladder rows">{RIGHTS.map((x) => <button key={x.name} aria-pressed={x.name === at} class={x[k] ? 'may' : ''} onClick={() => setAt(x.name)}>{x.name}</button>)}</div>
    <p class="sum"><b>{b.name}:</b> {de(b.from, 3)} bis {de(b.to, 3)} MHz, Status {b.status.replace(/P/, 'primär').replace(/S/, 'sekundär')}. {own ? <>Klasse {k.toUpperCase()}: <b>höchstens {own}</b>.</> : <>Klasse {k.toUpperCase()}: <b>kein Sendebetrieb</b>. Hören darf hier jeder.</>}</p>
    <p class="muted"><small>Probe: 300 ÷ {de((b.from + b.to) / 2, 1)} MHz = {de(300 / ((b.from + b.to) / 2), 2)} m</small></p>
  </Box>;
}
export function Relay() {
  const [band, set] = useState<'2' | '70'>('2'), [step, setStep] = useState(0), out = band === '2' ? 145.65 + step * 0.0125 : 438.7 + step * 0.025, input = out - (band === '2' ? 0.6 : 7.6);
  return <Box title="Relais rechnen">
    <Pick label="Band" of={[['2', '2 m'], ['70', '70 cm']]} value={band} set={set} />
    <Slider name="Relais" min={0} max={12} value={step} set={setStep} text={`Ausgabe ${out.toLocaleString('de', { minimumFractionDigits: 4 })} MHz`} />
    <div class="relay"><span>Du sendest<b>{input.toLocaleString('de', { minimumFractionDigits: 4 })}</b></span><i>→ Relais auf dem Berg →</i><span>Alle hören<b>{out.toLocaleString('de', { minimumFractionDigits: 4 })}</b></span></div>
    <p class="sum">Die Eingabe liegt <b>{band === '2' ? '600 kHz' : '7,6 MHz'} tiefer</b> als die Ausgabe.</p>
  </Box>;
}
export function Utc() {
  const [h, set] = useState(15.5), [summer, setSummer] = useState(false), show = (v: number) => { const x = ((v % 24) + 24) % 24; return `${String(Math.floor(x)).padStart(2, '0')}:${String(Math.round((x % 1) * 60)).padStart(2, '0')}`; }, u = h - (summer ? 2 : 1);
  return <Box title="Ortszeit und Weltzeit">
    <Pick label="Zeit" of={[['w', 'Winterzeit (MEZ)'], ['s', 'Sommerzeit (MESZ)']]} value={summer ? 's' : 'w'} set={(v) => setSummer(v === 's')} />
    <Slider name="Uhr an der Wand" min={0} max={23.5} step={0.5} value={h} set={set} text={show(h)} />
    <p class="sum">{show(h)} {summer ? 'MESZ − 2 h' : 'MEZ − 1 h'} = <b>{show(u)} UTC</b>{u < 0 ? ' am Vortag' : ''}</p>
    <p class="muted">Jetzt gerade: {new Date().toISOString().slice(11, 16)} UTC</p>
  </Box>;
}

// --- Games for everything that has no formula ----------------------------------------------------------------------
/** Put things into bins. For rules and terms, where only the right side matters. */
export function Sort({ title, bins, items }: { title: string; bins: string[]; items: [string, string, string?][] }) {
  const [order, setOrder] = useState(() => shuffle(items)), [at, setAt] = useState(0), [chosen, choose] = useState<string | null>(null), [good, setGood] = useState(0), x = order[at];
  if (!x) return <Box title={title}><p class="sum"><b>{good} von {items.length}</b> richtig einsortiert. <button class="link" onClick={() => { setOrder(shuffle(items)); setAt(0); setGood(0); choose(null); }}>Noch einmal</button></p></Box>;
  return <Box title={title}>
    <p class="card-text"><b>{x[0]}</b></p>
    <div class="chips">{bins.map((b) => <button key={b} class={`chip ${chosen === null ? '' : b === x[1] ? 'right' : b === chosen ? 'wrong' : ''}`} aria-disabled={chosen !== null} onClick={() => { if (chosen !== null) return; choose(b); if (b === x[1]) setGood(good + 1); }}>{b}</button>)}</div>
    <p role="status">{chosen !== null ? <>{chosen === x[1] ? <b>✓ Genau. </b> : <b>Nein: {x[1]}. </b>}{x[2]} <button class="link" onClick={() => { choose(null); setAt(at + 1); }}>Weiter ›</button></> : <span class="muted">{at + 1} von {order.length}</span>}</p>
  </Box>;
}
/** Tap things in the right order. */
export function Order({ title, steps }: { title: string; steps: string[] }) {
  const [mixed, setMixed] = useState(() => shuffle(steps)), [n, set] = useState(0), [wrong, setWrong] = useState('');
  return <Box title={title}>
    <ol class="ordered">{steps.slice(0, n).map((s) => <li key={s}>{s}</li>)}</ol>
    {n < steps.length ? <><p class="muted">Was kommt {n ? 'danach' : 'zuerst'}?</p><div class="chips">{mixed.filter((s) => !steps.slice(0, n).includes(s)).map((s) => <button key={s} class={`chip ${wrong === s ? 'wrong' : ''}`} onClick={() => { if (s === steps[n]) { set(n + 1); setWrong(''); } else setWrong(s); }}>{s}</button>)}</div></> : <p class="sum"><b>✓ Richtige Reihenfolge.</b> <button class="link" onClick={() => { set(0); setMixed(shuffle(steps)); }}>Noch einmal</button></p>}
  </Box>;
}
/** Learn symbols with the pictures of the catalogue. */
export function Symbols({ title, items }: { title: string; items: [file: string, name: string][] }) {
  const [order, setOrder] = useState(() => shuffle(items)), [at, setAt] = useState(0), [chosen, choose] = useState<string | null>(null), x = order[at % order.length], names = useMemo(() => shuffle([x[1], ...shuffle(items.filter((i) => i[1] !== x[1])).slice(0, 3).map((i) => i[1])]), [at, order]);
  return <Box title={title}>
    <img class="drawing" src={`exam/${x[0]}.svg`} alt="Schaltzeichen oder Bild, dessen Namen du suchst" />
    <div class="chips">{names.map((n) => <button key={n} class={`chip ${chosen === null ? '' : n === x[1] ? 'right' : n === chosen ? 'wrong' : ''}`} onClick={() => chosen === null && choose(n)}>{n}</button>)}</div>
    <p role="status">{chosen !== null ? <><b>{chosen === x[1] ? '✓ Richtig.' : `Das ist: ${x[1]}.`}</b> <button class="link" onClick={() => { choose(null); if ((at + 1) % order.length === 0) setOrder(shuffle(items)); setAt(at + 1); }}>Nächstes ›</button></> : <span class="muted">Wie heißt das?</span>}</p>
  </Box>;
}
