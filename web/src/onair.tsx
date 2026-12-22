// What is on the air: radio station names, the broadcast schedule and propagation.
import { serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { programMode } from './bands';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { api, freq, hear, info, span, type Ev } from './state';

export interface Radio { freq: number; pi: string; name: string; kind: string; text: string; last: number }
export interface Program { khz: number; station: string; language: string; target: string; country: string; days: string; remarks: string; from: number; to: number; uncertain: boolean }
export const radio = signal<Map<number, Radio>>(new Map());
const khz = (f: number) => Math.round(f / 1000);
export const radioAt = (f: number) => radio.value.get(khz(f));
export const loadRadio = () => api<Radio[]>('GET', '/radio').then((v) => (radio.value = new Map(v.map((r) => [khz(r.freq), r])))).catch(() => {});
export function noteRadio(e: Ev) {
  if (e.freq == null || !e.source) return;
  const old = radioAt(e.freq), same = old?.pi === e.source;
  radio.value = new Map(radio.value).set(khz(e.freq), { freq: e.freq, pi: e.source, name: e.name || (same && old!.name) || [...radio.value.values()].find((r) => r.pi === e.source && r.name)?.name || '', kind: e.data.kind || (same ? old!.kind : ''), text: e.data.text || (same ? old!.text : ''), last: e.time });
}

/** Broadcasts inside the received range right now. */
export const programs = signal<Program[]>([]);
/** Some stations share a frequency; those aimed at Europe are the more likely ones here. */
export const near = (p: Program) => (/^(Eu|CEu|WEu|D|EEu|NEu|SEu|.*Eu.*)$/.test(p.target) ? 0 : 1) + (p.uncertain ? 1 : 0);
export function programsAt(f: number): Program[] {
  return programs.value.filter((p) => Math.abs(p.khz * 1000 - f) < 1200).sort((a, b) => near(a) - near(b));
}
export function useSchedule() {
  const { center, usable } = span.value;
  useEffect(() => {
    if (!usable || center - usable / 2 > 30e6) { programs.value = []; return; }
    const load = () => void api<Program[]>('GET', `/schedule?low=${center - usable / 2}&high=${center + usable / 2}`).then((v) => (programs.value = v)).catch(() => {});
    // Not for every step of a scan.
    const t = setTimeout(load, 800), i = setInterval(load, 120_000);
    return () => { clearTimeout(t); clearInterval(i); };
  }, [center, usable]);
}

interface Propagation { time: number; sun: Record<string, string>; bands: [string, string, string][]; vhf: [string, string, string][]; sondes: { name: string; km: number; muf: number; fof2: number; foes: number | null; time: string }[] }
/** Height of the sun in degrees, good to about one degree. */
export function sun(lat: number, lon: number, ms: number) {
  const d = ms / 86400e3 - 10957.5, r = Math.PI / 180, g = (357.529 + 0.98560028 * d) * r;
  const l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = 23.439 * r;
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), dec = Math.asin(Math.sin(e) * Math.sin(l));
  const h = ((280.46062 + 360.98564737 * d + lon) * r) - ra;
  return Math.asin(Math.sin(lat * r) * Math.sin(dec) + Math.cos(lat * r) * Math.cos(dec) * Math.cos(h)) / r;
}
const PLACES: [string, string, number][] = [['80 m', '80m-40m', 3.7e6], ['40 m', '80m-40m', 7.1e6], ['30 m', '30m-20m', 10.12e6], ['20 m', '30m-20m', 14.2e6], ['17 m', '17m-15m', 18.13e6], ['15 m', '17m-15m', 21.25e6], ['12 m', '12m-10m', 24.95e6], ['10 m', '12m-10m', 28.5e6]];
export const listenTo = (f: number, m?: any) => { hear(f, m); location.hash = '#/listen'; };

export function Weather() {
  const [p, set] = useState<Propagation | null | undefined>(undefined);
  useEffect(() => {
    const load = () => void api<Propagation | null>('GET', '/propagation').then(set).catch(() => set(null));
    load();
    const t = setInterval(load, 300_000);
    return () => clearInterval(t);
  }, []);
  if (!p) return p === undefined ? null : <section class="panel"><h2>{tr('spaceWeather')}</h2><p class="muted">{tr('switchedOff')}</p></section>;
  const at = info.value?.position, day = sun(at?.lat ?? 51, at?.lon ?? 10, serverNow()) > 0;
  const k = Number(p.sun.kindex), age = (serverNow() - p.time) / 3600e3;
  const muf = p.sondes[0]?.muf ?? 0;
  // The estimate only knows day and night; the measurement knows what is really open now.
  const state = (group: string, f: number) => { const s = p.bands.find((b) => b[0] === group && b[1] === (day ? 'day' : 'night'))?.[2] ?? ''; return muf && f > muf * 1.15e6 && age < 3 ? 'Poor' : s; };
  const best = PLACES.filter(([, g, f]) => state(g, f) === 'Good').map(([n]) => n);
  const word: Record<string, [Key, string]> = { Good: ['good', 'good'], Fair: ['fair', 'fair'], Poor: ['poor', 'poor'] };
  return (
    <section class="panel">
      <h2>{tr('spaceWeather')}</h2>
      <div class="conditions">{PLACES.map(([name, group, f]) => {
        const w = word[state(group, f)];
        return <button key={name} class={`chip ${w?.[1] ?? ''}`} onClick={() => listenTo(f)}><b>{name}</b><small>{w ? tr(w[0]) : '–'}</small></button>;
      })}</div>
      <p>{k >= 5 ? tr('sunStorm') : k >= 4 ? tr('sunRestless') : best.length ? `${tr('bestNow')} ${best.join(', ')}` : tr('noneGood')}</p>
      {p.sondes.length > 0 && <p>{tr('mufNow')} <b>{freqText(Math.round(p.sondes[0].muf * 10) * 1e5)}</b> <small class="muted">({p.sondes[0].name}, {p.sondes[0].km} km)</small></p>}
      <p class="status"><span>{tr('flux')} {p.sun.solarflux}</span><span>{tr('spots')} {p.sun.sunspots}</span><span>K {p.sun.kindex}</span><span>A {p.sun.aindex}</span><span>{tr('flares')} {p.sun.xray}</span>
        {p.vhf.filter((v) => /europe/i.test(v[1]) && v[2] !== 'Band Closed').map((v) => <span key={v.join()}>{v[0]} {v[1]}: {v[2]}</span>)}</p>
      <p class="muted">{tr('asOf')} {new Date(p.time).toLocaleString(lang.value, { dateStyle: 'short', timeStyle: 'short' })}{age > 6 && ` (${tr('outdated')})`} · N0NBH, KC2G</p>
    </section>
  );
}

const hm = (t: number) => new Date(t).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
/** Codes of EiBi for the languages people here are most likely to look for. */
const LANGS: [string, Key][] = [['D', 'german'], ['E', 'english'], ['F', 'french'], ['S', 'spanish'], ['I', 'italian'], ['R', 'russian'], ['TU', 'turkish'], ['-', 'utility']];
export const langName = (c: string) => { const k = LANGS.find(([x]) => x === c); return k && c !== '-' ? tr(k[1]) : c; };
export function Schedule() {
  const [all, set] = useState<Program[] | null>(null), [language, setLanguage] = useState('D'), [q, setQ] = useState(''), [ahead, setAhead] = useState(0), [max, setMax] = useState(40);
  useEffect(() => {
    const since = serverNow() + ahead * 3600e3;
    void api<Program[]>('GET', `/schedule?low=0&high=30000000&since=${since}&until=${since + (ahead ? 3600e3 : 60e3)}`).then(set).catch(() => set([]));
  }, [ahead]);
  if (!all) return null;
  const s = q.trim().toLowerCase();
  const once = new Map<string, Program>();
  // Several entries of one station overlap; the longest tells enough.
  for (const p of all) { const key = `${p.khz}${p.station}`, o = once.get(key); if (!o || p.to - p.from > o.to - o.from) once.set(key, p); }
  const hit = [...once.values()].filter((p) => (language === '' || (language === '-' ? p.language.startsWith('-') : p.language.split(/[,/]/).includes(language))) && (!s || `${p.station} ${p.khz} ${p.country}`.toLowerCase().includes(s))).sort((a, b) => a.khz - b.khz);
  return (
    <section class="panel">
      <h2>{tr('schedule')}</h2>
      {all.length === 0 && ahead === 0 ? <p class="muted">{tr('switchedOff')}</p> : <>
        <div class="filters">
          <select aria-label={tr('language')} value={language} onChange={(e) => { setLanguage(e.currentTarget.value); setMax(40); }}><option value="">{tr('all')}</option>{LANGS.map(([c, n]) => <option key={c} value={c}>{tr(n)}</option>)}</select>
          <select aria-label={tr('startTime')} value={ahead} onChange={(e) => setAhead(Number(e.currentTarget.value))}><option value={0}>{tr('now')}</option>{[1, 2, 3, 6, 12].map((h) => <option key={h} value={h}>{hm(serverNow() + h * 3600e3)}</option>)}</select>
          <input type="search" placeholder={tr('searchStation')} aria-label={tr('searchStation')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        </div>
        <ul class="plain">{hit.slice(0, max).map((p) => (
          <li key={`${p.khz}${p.from}${p.station}${p.target}`}><span><b>{p.station}</b>{p.uncertain && ' ?'}<br /><small class="muted">{p.to - p.from >= 86400e3 ? tr('allDay') : `${hm(p.from)} – ${hm(p.to)}`} · {p.language.split(',').map(langName).join(', ')}</small></span>
            <button class="link" title={tr('tune')} onClick={() => listenTo(p.khz * 1000, programMode(p.station, p.language))}>{freqText(p.khz * 1000)}</button></li>))}</ul>
        {hit.length === 0 && <p class="muted">{tr('noResults')}</p>}
        {hit.length > max && <button class="more" onClick={() => setMax(max + 100)}>{tr('showMore')} ({hit.length - max})</button>}
        <p class="muted">{tr('scheduleHint')} EiBi</p>
      </>}
    </section>
  );
}
/** Text under the dial for broadcast stations. */
export function nowPlaying(): string | null {
  const r = radioAt(freq.value);
  if (freq.value > 87e6 && freq.value < 109e6) return r?.text || null;
  if (freq.value > 30e6) return null;
  const p = programsAt(freq.value);
  return p.length ? `${tr('probably')} ${p.slice(0, 3).map((x) => `${x.station} (${x.language})`).join(', ')}` : null;
}
