// Where to listen for a task or a question: frequencies on which something is or was just heard, not only bands.
import { useEffect, useMemo, useState } from 'preact/hooks';
import { bandAt, identify, type Found, type Mode } from '../bands';
import { serverNow } from '../clock';
import { ago, freqText } from '../format';
import type { Station } from '../markers';
import { near, radio, type Program } from '../onair';
import { airOf, reach, sunAt, type Propagation, type State } from '../reach';
import { api, fm, freq, info, playing, signals, type Ev } from '../state';

export type Where = 'fm' | 'broadcast' | 'ham80' | 'ham40' | 'ham20' | 'cw' | 'ft8' | 'repeater' | 'beacon' | 'time' | 'data2m' | 'satellite';
export interface Place { f: number; m: Mode; name: string; /** Why this one. */ note?: string }
const FIXED: Record<Where, Place[]> = {
  fm: [{ f: 98e6, m: 'wfm', name: 'UKW-Band' }],
  broadcast: [{ f: 6.07e6, m: 'am', name: '49-m-Band' }, { f: 7.3e6, m: 'am', name: '41-m-Band' }, { f: 9.6e6, m: 'am', name: '31-m-Band' }],
  ham80: [{ f: 3.7e6, m: 'lsb', name: '80 m' }],
  ham40: [{ f: 7.1e6, m: 'lsb', name: '40 m' }, { f: 7.16e6, m: 'lsb', name: '40 m, oben' }, { f: 3.7e6, m: 'lsb', name: '80 m' }],
  ham20: [{ f: 14.2e6, m: 'usb', name: '20 m' }, { f: 14.27e6, m: 'usb', name: '20 m, oben' }, { f: 7.1e6, m: 'lsb', name: '40 m' }],
  cw: [{ f: 7.02e6, m: 'cw', name: '40 m, Bandanfang' }, { f: 14.03e6, m: 'cw', name: '20 m, Bandanfang' }, { f: 3.53e6, m: 'cw', name: '80 m, Bandanfang' }],
  ft8: ([[7.074, '40 m'], [14.074, '20 m'], [3.573, '80 m'], [10.136, '30 m'], [5.357, '60 m'], [18.1, '17 m'], [21.074, '15 m'], [28.074, '10 m'], [1.84, '160 m']] as const).map(([f, name]) => ({ f: Math.round(f * 1e6), m: 'usb', name: `FT8, ${name}` })),
  repeater: [{ f: 145.6e6, m: 'nfm', name: '2 m, Ausgabe' }, { f: 439.2e6, m: 'nfm', name: '70 cm, Ausgabe' }],
  beacon: [{ f: 14.1e6, m: 'cw', name: 'Bakenprojekt, 20 m' }, { f: 21.15e6, m: 'cw', name: 'Bakenprojekt, 15 m' }],
  time: [{ f: 77.5e3, m: 'cw', name: 'Zeitzeichen DCF77' }],
  data2m: [{ f: 144.8e6, m: 'nfm', name: 'APRS' }],
  satellite: [{ f: 145.8e6, m: 'nfm', name: 'Raumstation ISS' }],
};
const DAY = 86400e3;
/** Places that depend on the ionosphere, the open bands first. */
const BY_AIR: Where[] = ['ham80', 'ham40', 'ham20', 'cw', 'ft8', 'beacon'];
const WORD: Record<State, string> = { open: 'jetzt offen', maybe: 'vielleicht offen', near: 'nur nahe Stationen', damped: 'jetzt gedämpft', closed: 'jetzt geschlossen' };
const RANK: State[] = ['open', 'maybe', 'near', 'damped', 'closed'];

type Heard = Pick<Ev, 'freq' | 'time' | 'source'>;
/** Morse stations by frequency, the newest first. A call sign that was read at any time names the place. */
export function morse(list: Heard[], most = 4): (Place & { time: number })[] {
  const at = new Map<number, { f: number; m: Mode; name: string; time: number }>();
  for (const e of [...list].sort((a, b) => b.time - a.time)) {
    if (e.freq == null) continue;
    const k = Math.round(e.freq / 200), old = at.get(k) ?? at.get(k - 1) ?? at.get(k + 1);
    if (!old) at.set(k, { f: e.freq, m: 'cw', name: e.source ?? 'Morsezeichen', time: e.time });
    else if (old.name === 'Morsezeichen' && e.source) old.name = e.source;
  }
  return [...at.values()].slice(0, most);
}
/** What the receiver sees at this moment and suits the task, the strongest first. */
export function visible(list: Found[], where: Where, most = 6): Place[] {
  const kind = where === 'cw' ? 'cw' : where.startsWith('ham') ? 'ssb' : null;
  if (!kind) return [];
  return list.filter((s) => s.active && !s.noise && s.center < 30e6 && bandAt(s.center)?.group === 'amateur').map((s) => ({ s, g: identify(s) })).filter((x) => x.g.kind === kind)
    .sort((a, b) => b.s.snr - a.s.snr).slice(0, most).map(({ s, g }) => ({ f: g.freq, m: g.mode, name: kind === 'cw' ? 'Morsen' : 'Stimme', note: `${Math.round(s.snr)} dB über dem Rauschen` }));
}

function usePlaces(where: Where): Place[] {
  const [found, set] = useState<Place[]>([]), [air, setAir] = useState<Propagation | null>(null), [last, setLast] = useState<Map<number, number>>(new Map());
  useEffect(() => {
    let on = true;
    const now = serverNow(), got = (v: Place[]) => { if (on) set(v); };
    set([]);
    if (where === 'broadcast') void api<Program[]>('GET', `/schedule?low=5900000&high=9900000&since=${now}&until=${now + 60e3}`).then((v) => {
      // Those that send to Europe come first, and of those the ones in German.
      const once = new Map<number, Program>(), rank = (p: Program) => near(p) * 2 + (p.language === 'D' ? 0 : 1);
      for (const p of [...v].sort((a, b) => rank(a) - rank(b))) if (!once.has(p.khz)) once.set(p.khz, p);
      got([...once.values()].slice(0, 5).map((p) => ({ f: p.khz * 1e3, m: 'am', name: p.station, note: p.language === 'D' ? 'auf Deutsch' : undefined })));
    }).catch(() => {});
    if (where === 'repeater') void Promise.all(['low=145575000&high=145800000', 'low=438600000&high=439450000'].map((r) => api<Station[]>('GET', `/stations?${r}`).catch(() => []))).then((v) => got(v.flatMap((x) => x.slice(0, 3)).map((s) => ({ f: s.freq, m: 'nfm', name: s.name, note: s.km == null ? undefined : `${Math.round(s.km)} km` })))).catch(() => {});
    if (where === 'cw') void api<Ev[]>('GET', `/events?decoder=cw&limit=300&since=${now - DAY}`).then((v) => got(morse(v).map((p) => ({ ...p, note: `gehört vor ${ago(p.time)}` })))).catch(() => {});
    if (where === 'ft8') void api<Ev[]>('GET', `/events?decoder=ft8&limit=1000&since=${now - DAY}`).then((v) => { const m = new Map<number, number>(); for (const e of v) if (e.freq != null) m.set(e.freq, Math.max(m.get(e.freq) ?? 0, e.time)); if (on) setLast(m); }).catch(() => {});
    if (BY_AIR.includes(where)) void api<Propagation | null>('GET', '/propagation').then((p) => { if (on) setAir(p); }).catch(() => {});
    return () => { on = false; };
  }, [where]);
  if (where === 'fm') {
    const now = new Set(fm.value.map(([f]) => Math.round(f / 1e3))), known = [...radio.value.values()].filter((r) => r.name).sort((a, b) => Number(now.has(Math.round(b.freq / 1e3))) - Number(now.has(Math.round(a.freq / 1e3)))).slice(0, 5);
    return known.length ? known.map((r) => ({ f: r.freq, m: 'wfm', name: r.name })) : FIXED.fm;
  }
  if (!BY_AIR.includes(where)) return found.length ? found : FIXED[where];
  const at = info.value?.position, sun = sunAt(serverNow(), at?.lat ?? 51, at?.lon ?? 10), a = air && airOf(air, serverNow(), sun);
  const bands = FIXED[where].map((p) => { const state = a && reach(a, p.f / 1e6, sun).state, t = last.get(p.f); return { p: { ...p, note: [state && WORD[state], t && `gehört vor ${ago(t)}`].filter(Boolean).join(', ') || undefined }, rank: state ? RANK.indexOf(state) : 0 }; }).sort((x, y) => x.rank - y.rank).map((x) => x.p);
  return [...found, ...bands].slice(0, where === 'ft8' ? 5 : 6);
}

export function Spots({ where, also = [], off, on, pick, most }: { where: Where; also?: Place[]; off: boolean; on: boolean; pick: (p: Place) => void; most?: number }) {
  const all = usePlaces(where), places = [...(most ? all.slice(0, most) : all), ...also], seen = useMemo(() => visible(signals.value, where, most ?? 6), [signals.value, where, most]);
  const chip = (p: Place) => <button key={p.f} class="chip" disabled={off} aria-pressed={on && freq.value === p.f && playing.value} onClick={() => pick(p)}>▶ {p.name}<small>{freqText(p.f)}</small>{p.note && <small>{p.note}</small>}</button>;
  return <>
    <p class="chips spots">{places.map(chip)}</p>
    {seen.length > 0 ? <><p class="muted"><small>Gerade im Wasserfall zu sehen, vermutlich:</small></p><p class="chips spots seen">{seen.map(chip)}</p></>
      : where.startsWith('ham') && <p class="muted"><small>Sobald der Empfänger auf dem Band steht, erscheinen hier die einzelnen Stationen mit ihrer Frequenz.</small></p>}
  </>;
}
