// The real receiver inside a lesson. The task watches what somebody does and ticks off what is reached.
import { useEffect, useState } from 'preact/hooks';
import { isDigital, PASSBAND, type Mode } from '../bands';
import { freqText } from '../format';
import { autoSquelch, edge, freq, hear, info, meter, mode, pass, play, playing, recording, setMode, soundBlocked, span, squelch, stop, tune, update } from '../state';
import { Waterfall } from '../waterfall';
import { Instruments, type Kind } from './instruments';
import { Spots, type Place, type Where } from './spots';
import { done as reached, finish } from './progress';

export type { Place, Where } from './spots';
export interface Goal { say: string; /** Looks at the receiver; `since` is how long the task has been open in seconds. */ ok?: (seen: Seen) => boolean }
/** What happened since the task was opened. */
export interface Seen { modes: Set<Mode>; freqs: number[]; width: number; mode: Mode; freq: number; above: number; heard: number; closed: boolean; opened: boolean }
export interface Task { id: string; title: string; text: string; where: Where; /** Offered besides the places of `where`. */ also?: Place[]; /** A button for twice the frequency. */ double?: boolean; goals: Goal[]; /** Instruments to look at, usually both. */ show?: Kind[]; /** Instead, when there is nothing on the air or the receiver is in use. */ model?: preact.ComponentChildren }

const MODES: Mode[] = ['am', 'nfm', 'wfm', 'usb', 'lsb', 'cw'];
const WIDTHS: Partial<Record<Mode, [number, number]>> = { am: [2000, 11000], nfm: [5000, 22000], wfm: [60e3, 220e3], usb: [500, 5000], lsb: [500, 5000], cw: [50, 1000] };
function Set_({ double }: { double?: boolean }) {
  const m = mode.value, width = pass.value[1] - pass.value[0], lim = WIDTHS[m], step = m === 'wfm' ? 100e3 : m === 'nfm' ? 12.5e3 : m === 'am' ? 5e3 : 100;
  const s = span.value, off = s.full > 0 && Math.abs(freq.value - s.center) > s.full / 2;
  return <>
    <div class="water"><Waterfall /></div>
    <div class="dial"><button aria-label="Tiefer" onClick={() => tune(freq.value - step)}>‹</button><output>{freqText(freq.value)}</output><button aria-label="Höher" onClick={() => tune(freq.value + step)}>›</button>{double && <><button onClick={() => hear(freq.value * 2, m)}>× 2</button><button onClick={() => hear(freq.value / 2, m)}>÷ 2</button></>}<button class="primary" onClick={() => (playing.value ? stop() : play())}>{playing.value ? '■ Stopp' : '▶ Hören'}</button></div>
    <div class="modes" role="group" aria-label="Betriebsart">{MODES.map((x) => <button key={x} aria-pressed={x === m} onClick={() => setMode(x)}>{x === 'nfm' ? 'FM schmal' : x === 'wfm' ? 'FM breit' : x.toUpperCase()}</button>)}</div>
    {lim && !isDigital(m) && <label class="slider">Filterbreite<input type="range" min={lim[0]} max={lim[1]} step={m === 'cw' ? 10 : m === 'wfm' ? 5000 : 100} value={width} onInput={(e) => { const w = Number(e.currentTarget.value); pass.value = m === 'usb' ? [150, 150 + w] : m === 'lsb' ? [-150 - w, -150] : [-w / 2, w / 2]; update(); }} /><output>{(width / 1000).toLocaleString('de', { maximumFractionDigits: 1 })} kHz</output></label>}
    <label class="slider">Rauschsperre<input type="range" min={-121} max={-20} value={autoSquelch.value ? -121 : (squelch.value ?? -121)} onInput={(e) => { const v = Number(e.currentTarget.value); autoSquelch.value = false; squelch.value = v <= -121 ? null : v; update(); }} /><output>{autoSquelch.value ? 'automatisch' : squelch.value === null ? 'aus' : `${squelch.value} dB`}</output></label>
    {soundBlocked() ? <p class="muted">Der Browser hält den Ton zurück. Tippe auf Hören.</p> : off ? <p class="muted">Der Empfänger ist gerade woanders. Vielleicht nutzt ihn jemand; dann wird gefragt.</p> : null}
  </>;
}

export function Practice({ task }: { task: Task }) {
  const [open, setOpen] = useState(false), [other, setOther] = useState(false), [met, setMet] = useState<boolean[]>(() => task.goals.map(() => false)), over = reached(`x:${task.id}`);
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
      <Spots where={task.where} also={task.also} off={busy || away} on={open} pick={start} />
      {busy ? <p class="muted">Gerade läuft eine Aufnahme, die nicht gestört wird. Die Lektion geht auch ohne diese Aufgabe weiter.</p> : away ? <p class="muted">Der Empfänger ist gerade nicht erreichbar.</p> : null}
      {open && <div class="set"><Set_ double={task.double} /></div>}
      <Instruments show={task.show ?? ['meter', 'scope']} own />
      {(open || over) && <ul class="goals">{task.goals.map((g, i) => <li key={i} class={met[i] || over ? 'met' : ''}>{g.ok || met[i] || over ? <><span aria-hidden="true">{met[i] || over ? '✓' : '○'}</span> {g.say}</> : <button class="chip" onClick={() => setMet(met.map((x, k) => x || k === i))}>{g.say}</button>}</li>)}</ul>}
      {met.every(Boolean) && <p class="verdict ok" role="status"><b>Geschafft!</b> Genau das passiert auch in einem richtigen Funkgerät.</p>}
      {task.model && <p><button class="link" onClick={() => setOther(!other)}>{other ? 'Modell ausblenden' : 'Nichts zu hören? Im Modell ausprobieren'}</button></p>}
      {other && task.model}
    </section>
  );
}
export const usual = (m: Mode) => PASSBAND[m][1] - PASSBAND[m][0];
export const mayListen = () => info.value?.user?.role !== 'public';
