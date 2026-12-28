// The real receiver inside a lesson. The task watches what somebody does and ticks off what is reached.
import { useEffect, useState } from 'preact/hooks';
import { isDigital, PASSBAND, type Mode } from '../bands';
import { freqText } from '../format';
import { radio } from '../onair';
import type { Station } from '../markers';
import { api, autoSquelch, edge, freq, hear, info, meter, mode, pass, play, playing, recording, setMode, soundBlocked, span, squelch, stop, tune, update } from '../state';
import { Waterfall } from '../waterfall';
import { done as reached, finish } from './progress';

export type Where = 'fm' | 'broadcast' | 'ham80' | 'ham40' | 'ham20' | 'cw' | 'ft8' | 'repeater' | 'beacon' | 'time' | 'data2m' | 'satellite';
export interface Place { f: number; m: Mode; name: string }
const FIXED: Partial<Record<Where, Place[]>> = {
  fm: [{ f: 98e6, m: 'wfm', name: 'UKW-Band' }],
  broadcast: [{ f: 6.07e6, m: 'am', name: '49-m-Band' }, { f: 7.3e6, m: 'am', name: '41-m-Band' }, { f: 9.6e6, m: 'am', name: '31-m-Band' }],
  ham80: [{ f: 3.7e6, m: 'lsb', name: '80 m' }],
  ham40: [{ f: 7.1e6, m: 'lsb', name: '40 m' }, { f: 7.16e6, m: 'lsb', name: '40 m, oben' }, { f: 3.7e6, m: 'lsb', name: '80 m' }],
  ham20: [{ f: 14.2e6, m: 'usb', name: '20 m' }, { f: 14.27e6, m: 'usb', name: '20 m, oben' }, { f: 7.1e6, m: 'lsb', name: '40 m' }],
  cw: [{ f: 7.02e6, m: 'cw', name: '40 m, Bandanfang' }, { f: 14.03e6, m: 'cw', name: '20 m, Bandanfang' }, { f: 3.53e6, m: 'cw', name: '80 m, Bandanfang' }],
  ft8: [{ f: 7.074e6, m: 'usb', name: '40 m' }, { f: 14.074e6, m: 'usb', name: '20 m' }, { f: 3.573e6, m: 'usb', name: '80 m' }],
  repeater: [{ f: 145.6e6, m: 'nfm', name: '2 m, Ausgabe' }, { f: 439.2e6, m: 'nfm', name: '70 cm, Ausgabe' }],
  beacon: [{ f: 14.1e6, m: 'cw', name: 'Bakenprojekt, 20 m' }, { f: 21.15e6, m: 'cw', name: 'Bakenprojekt, 15 m' }],
  time: [{ f: 77.5e3, m: 'cw', name: 'Zeitzeichen DCF77' }],
  data2m: [{ f: 144.8e6, m: 'nfm', name: 'APRS' }],
  satellite: [{ f: 145.8e6, m: 'nfm', name: 'Raumstation ISS' }],
};
/** Places that are known to be on the air at this station come first. */
function usePlaces(where: Where): Place[] {
  const [found, set] = useState<Place[]>([]);
  useEffect(() => {
    set([]);
    if (where === 'broadcast') void api<{ khz: number; station: string }[]>('GET', `/schedule?low=5900000&high=9900000&since=${Date.now()}&until=${Date.now() + 60e3}`).then((v) => { const once = new Map<number, string>(); for (const p of v) if (!once.has(p.khz)) once.set(p.khz, p.station); set([...once].slice(0, 5).map(([k, n]) => ({ f: k * 1e3, m: 'am', name: n }))); }).catch(() => {});
    if (where === 'repeater') void Promise.all(['low=145575000&high=145800000', 'low=438600000&high=439450000'].map((r) => api<Station[]>('GET', `/stations?${r}`).catch(() => []))).then((v) => set(v.flatMap((x) => x.slice(0, 3)).map((s) => ({ f: s.freq, m: 'nfm', name: s.name })))).catch(() => {});
  }, [where]);
  const known = where === 'fm' ? [...radio.value.values()].filter((r) => r.name).slice(0, 5).map((r) => ({ f: r.freq, m: 'wfm' as Mode, name: r.name })) : found;
  return known.length ? known : (FIXED[where] ?? []);
}

export interface Goal { say: string; /** Looks at the receiver; `since` is how long the task has been open in seconds. */ ok?: (seen: Seen) => boolean }
/** What happened since the task was opened. */
export interface Seen { modes: Set<Mode>; freqs: number[]; width: number; mode: Mode; freq: number; above: number; heard: number; closed: boolean; opened: boolean }
export interface Task { id: string; title: string; text: string; where: Where; /** Offered besides the places of `where`. */ also?: Place[]; /** A button for twice the frequency. */ double?: boolean; goals: Goal[]; /** Instead, when there is nothing on the air or the receiver is in use. */ model?: preact.ComponentChildren }

const MODES: Mode[] = ['am', 'nfm', 'wfm', 'usb', 'lsb', 'cw'];
const WIDTHS: Partial<Record<Mode, [number, number]>> = { am: [2000, 11000], nfm: [5000, 22000], wfm: [60e3, 220e3], usb: [500, 5000], lsb: [500, 5000], cw: [50, 1000] };
function Set_({ double }: { double?: boolean }) {
  const m = mode.value, width = pass.value[1] - pass.value[0], lim = WIDTHS[m], step = m === 'wfm' ? 100e3 : m === 'nfm' ? 12.5e3 : m === 'am' ? 5e3 : 100;
  const s = span.value, off = s.full > 0 && Math.abs(freq.value - s.center) > s.full / 2;
  const signal = meter.value ? Math.max(0, Math.min(100, ((meter.value.level + 120) / 110) * 100)) : 0;
  return <>
    <div class="water"><Waterfall /></div>
    <div class="dial"><button aria-label="Tiefer" onClick={() => tune(freq.value - step)}>‹</button><output>{freqText(freq.value)}</output><button aria-label="Höher" onClick={() => tune(freq.value + step)}>›</button>{double && <><button onClick={() => hear(freq.value * 2, m)}>× 2</button><button onClick={() => hear(freq.value / 2, m)}>÷ 2</button></>}<button class="primary" onClick={() => (playing.value ? stop() : play())}>{playing.value ? '■ Stopp' : '▶ Hören'}</button></div>
    <div class="modes" role="group" aria-label="Betriebsart">{MODES.map((x) => <button key={x} aria-pressed={x === m} onClick={() => setMode(x)}>{x === 'nfm' ? 'FM schmal' : x === 'wfm' ? 'FM breit' : x.toUpperCase()}</button>)}</div>
    {lim && !isDigital(m) && <label class="slider">Filterbreite<input type="range" min={lim[0]} max={lim[1]} step={m === 'cw' ? 10 : m === 'wfm' ? 5000 : 100} value={width} onInput={(e) => { const w = Number(e.currentTarget.value); pass.value = m === 'usb' ? [150, 150 + w] : m === 'lsb' ? [-150 - w, -150] : [-w / 2, w / 2]; update(); }} /><output>{(width / 1000).toLocaleString('de', { maximumFractionDigits: 1 })} kHz</output></label>}
    <label class="slider">Rauschsperre<input type="range" min={-121} max={-20} value={autoSquelch.value ? -121 : (squelch.value ?? -121)} onInput={(e) => { const v = Number(e.currentTarget.value); autoSquelch.value = false; squelch.value = v <= -121 ? null : v; update(); }} /><output>{autoSquelch.value ? 'automatisch' : squelch.value === null ? 'aus' : `${squelch.value} dB`}</output></label>
    <div class="meter"><div class="bar" role="meter" aria-label="Signalstärke" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(signal)}><div style={{ width: `${signal}%` }} class={meter.value && !meter.value.open ? 'closed' : ''} /></div><span>{meter.value ? `${meter.value.level.toFixed(0)} dB` : '–'}</span></div>
    {soundBlocked() ? <p class="muted">Der Browser hält den Ton zurück. Tippe auf Hören.</p> : off ? <p class="muted">Der Empfänger ist gerade woanders. Vielleicht nutzt ihn jemand; dann wird gefragt.</p> : null}
  </>;
}

export function Practice({ task }: { task: Task }) {
  const places = [...usePlaces(task.where), ...(task.also ?? [])], [open, setOpen] = useState(false), [other, setOther] = useState(false), [met, setMet] = useState<boolean[]>(() => task.goals.map(() => false)), over = reached(`x:${task.id}`);
  const [seen] = useState<Seen>(() => ({ modes: new Set(), freqs: [], width: 0, mode: mode.value, freq: 0, above: 0, heard: 0, closed: false, opened: false }));
  const busy = !!recording.value, away = !edge.value?.connected;
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => {
      if (!playing.value) return;
      const m = meter.value;
      seen.modes.add(mode.value); seen.mode = mode.value; seen.width = pass.value[1] - pass.value[0]; seen.heard += 0.5;
      if (seen.freq !== freq.value) { seen.freq = freq.value; seen.freqs.push(freq.value); }
      seen.above = m && m.noise !== null ? m.level - m.noise : 0;
      if (m && squelch.value !== null && !autoSquelch.value) { if (m.open) seen.opened = true; else seen.closed = true; }
      setMet((v) => { const n = task.goals.map((g, i) => v[i] || (g.ok ? g.ok(seen) : false)); return n.some((x, i) => x !== v[i]) ? n : v; });
    }, 500);
    return () => clearInterval(t);
  }, [open]);
  useEffect(() => { if (met.every(Boolean)) finish(`x:${task.id}`); }, [met]);
  const start = (p: Place) => { hear(p.f, p.m); setOpen(true); };
  return (
    <section class="practice">
      <h3>{over && '✓ '}Am echten Signal: {task.title}</h3>
      <p>{task.text}</p>
      <p class="chips">{places.map((p) => <button key={p.f} class="chip" disabled={busy || away} aria-pressed={open && freq.value === p.f && playing.value} onClick={() => start(p)}>▶ {p.name}<small>{freqText(p.f)}</small></button>)}</p>
      {busy ? <p class="muted">Gerade läuft eine Aufnahme, die nicht gestört wird. Die Lektion geht auch ohne diese Aufgabe weiter.</p> : away ? <p class="muted">Der Empfänger ist gerade nicht erreichbar.</p> : null}
      {open && <div class="set"><Set_ double={task.double} /></div>}
      {(open || over) && <ul class="goals">{task.goals.map((g, i) => <li key={i} class={met[i] || over ? 'met' : ''}>{g.ok || met[i] || over ? <><span aria-hidden="true">{met[i] || over ? '✓' : '○'}</span> {g.say}</> : <button class="chip" onClick={() => setMet(met.map((x, k) => x || k === i))}>{g.say}</button>}</li>)}</ul>}
      {met.every(Boolean) && <p class="verdict ok" role="status"><b>Geschafft!</b> Genau das passiert auch in einem richtigen Funkgerät.</p>}
      {task.model && <p><button class="link" onClick={() => setOther(!other)}>{other ? 'Modell ausblenden' : 'Nichts zu hören? Im Modell ausprobieren'}</button></p>}
      {other && task.model}
    </section>
  );
}
export const usual = (m: Mode) => PASSBAND[m][1] - PASSBAND[m][0];
export const mayListen = () => info.value?.user?.role !== 'public';
