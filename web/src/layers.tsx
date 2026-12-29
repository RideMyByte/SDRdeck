// What lies on the map besides stations: satellite pictures and what the received weather reports say, with their times.
import { signal } from '@preact/signals';
import L from 'leaflet';
import { airs, type Air } from './airs';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { coastAt, pressures, stationAt, stepAt, strongest } from './chart';
import { serverNow } from './clock';
import { digest, readable } from './digest';
import { timeline } from './focus';
import { GROUNDS, ground, offline, shownGround } from './basemap';
import { ago, since } from './format';
import { pulse } from './live';
import { lang, tr, type Key } from './i18n';
import { every } from './poll';
import { RainPanel, rainAge, useRain } from './radar';
import { num, span, wind } from './report';
import { newest as lastPass, type Layer } from './satday';
import { allowed, LAYERS, maps, stamp, title, useMaps } from './satmap';
import { api, events, stored, type Ev } from './state';
import { Icon } from './symbols';
import { seaName } from './weather';

const HOUR = 3600e3;
type Kind = 'wind' | 'pressure' | 'warnings' | 'stations';
const KINDS: [Kind, Key][] = [['wind', 'lyWind'], ['pressure', 'lyPressure'], ['warnings', 'lyWarnings'], ['stations', 'lyStations']];
interface Choice { picture: Layer | null; ground: number; opacity: number; weather: number; kinds: Kind[] }
const choice = stored<Choice>('mapLayers2', { picture: 'clouds', ground: 100, opacity: 80, weather: 80, kinds: KINDS.map((k) => k[0]) });
const change = (c: Partial<Choice>) => (choice.value = { ...choice.value, ...c });
export const open = signal(false);
/** Hours from now for the wind; starts anew with the page. */
const ahead = signal(0);
const reports = signal<Ev[]>([]);

/** How strongly every kind of station is drawn, in percent. */
export const strength = stored<Record<string, number>>('mapStrength', {});
export const strengthOf = (k: string) => (strength.value[k] ?? 100) / 100;

/** "8.9 °C, 78 %, wind 3 km/h, 1013 hPa" */
export const airText = (a: Air) => { const n = (v: number, d = 0) => v.toLocaleString(lang.value, { maximumFractionDigits: d }); return [`${n(a.temp, 1)} °C`, a.hum !== undefined && `${a.hum} %`, a.wind !== undefined && `${tr('wxWind')} ${n(a.wind)} km/h`, a.press !== undefined && `${n(a.press)} hPa`].filter(Boolean).join(', '); };

export const LayerChip = () => <button class="chip only" aria-pressed={open.value} aria-label={tr('lyTitle')} title={tr('lyTitle')} style={{ '--hue': 'var(--accent)' }} onClick={() => (open.value = !open.value)}><Icon of="layers" /></button>;

/** Built from text nodes, because the text comes from the air. */
const line = (tag: string, s: string, c = '') => { const e = document.createElement(tag); e.textContent = s; e.className = c; return e; };
const box = (...v: (HTMLElement | null | false)[]) => { const d = document.createElement('div'); d.className = 'details'; d.append(...v.filter((x) => !!x) as HTMLElement[]); return d; };
const level = (f: number) => (f >= 8 ? 'gale' : f >= 6 ? 'strong' : '');
const say = (s: string) => (lang.value === 'de' ? readable(s) : s);
const arrow = (from: number | null) => (from === null ? '<i class="dot"></i>' : `<svg viewBox="-8 -8 16 16" style="transform:rotate(${Math.round(from + 180)}deg)"><path d="M0 -7.5 4 .5 1.3 -.6V7.5H-1.3V-.6L-4 .5Z"/></svg>`);
/** Damaged directions such as SUEDSUEDWEST in degrees; null if there is none. */
export function bearing(s: string | null): number | null {
  const p = (s ?? '').match(/NORD|SUED|OST|WEST/g);
  if (!p?.length || p.length > 3) return null;
  const at: Record<string, number> = { NORD: 0, OST: 90, SUED: 180, WEST: 270 }, mean = (a: number, b: number) => { const t = ((b - a + 540) % 360) - 180; return Math.abs(t) > 90 ? null : (a + t / 2 + 360) % 360; };
  const v = p.map((x) => at[x]);
  if (v.length === 1) return v[0];
  const two = mean(v[v.length - 2], v[v.length - 1]);
  return v.length === 2 || two === null ? two : mean(v[0], two);
}

interface Mark { at: [number, number]; size: [number, number]; html: string; class: string; text?: string; popup: () => HTMLElement; line?: [number, number] | null; name: string }

/** `heard`: this station lies on the map itself and shows its temperature there. */
export function Layers({ map, until, kinds, heard }: { map: { current: L.Map | null }; until: number | null; kinds: [string, string][]; heard: (source: string) => boolean }) {
  useMaps();
  const [ready, setReady] = useState(false), [, tick] = useState(0), c = choice.value, use = allowed();
  // The map itself is created after this has been drawn for the first time.
  useEffect(() => { setReady(true); return every(60_000, () => tick((n) => n + 1)); }, []);
  const now = until ?? serverNow(), time = Math.round(now / 600e3) * 600e3, target = time + ahead.value * HOUR;

  // Pictures
  const on = useRef(new Map<string, L.ImageOverlay>()), passes = maps.value?.passes ?? [], pass = c.picture && use ? lastPass(passes, c.picture, until) : null;
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    // Pictures above the map images and below everything that was heard; the weather between lines and stations.
    for (const [name, z] of [['satellite', '250'], ['weather', '450']]) if (!m.getPane(name)) { const p = m.createPane(name); p.style.zIndex = z; if (name === 'satellite') p.style.pointerEvents = 'none'; }
    m.getPane('satellite')!.style.opacity = String(c.opacity / 100);
    m.getPane('weather')!.style.opacity = String(c.weather / 100);
    m.getPane('tilePane')!.style.opacity = String(c.ground / 100);
  }, [ready, c.opacity, c.weather, c.ground]);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    const want = new Map(pass ? [[`${pass.recording} ${c.picture} ${pass.time}`, pass]] : []);
    for (const [k, o] of on.current) if (!want.has(k)) { o.remove(); on.current.delete(k); }
    for (const [k, p] of want) {
      if (!on.current.has(k)) on.current.set(k, L.imageOverlay(`/api/satmaps/${p.recording}/${c.picture}?t=${p.time}`, p.layers[c.picture!]!, { pane: 'satellite', alt: `${p.name} ${stamp(p.time)}` }).addTo(m));
    }
  }, [ready, c.picture, pass?.recording, pass?.time]);

  const rained = useRain(map, ready, until);

  // Reports
  const active = use && c.kinds.length > 0, newest = events.value.find((e) => e.category === 'weather')?.id, long = until !== null && serverNow() - until > 6 * HOUR;
  useEffect(() => { if (active) void api<Ev[]>('GET', `/events?category=weather&limit=3000&since=${serverNow() - (long ? 11 : 4) * 24 * HOUR}`).then((v) => (reports.value = v)).catch(() => {}); }, [active, newest, long]);
  const d = useMemo(() => (active ? digest(reports.value.filter((e) => e.time <= time && e.time > time - 96 * HOUR)) : null), [active, reports.value, time]);
  const winds = useMemo(() => (d && c.kinds.includes('wind') ? d.seas.flatMap((s) => { const x = stepAt(s, target); return x ? [{ s, x }] : []; }).sort((a, b) => b.x.seen - a.x.seen) : []), [d, c.kinds, target]);
  const situation = d?.situation.find((s) => time - s.time < 26 * HOUR), warned = d?.warnings && time - d.warnings.time < 12 * HOUR ? d.warnings : null;
  const regional = [...airs.value.values()].filter((a) => a.time <= time + 600e3 && !heard(a.source));
  const marks = useMemo(() => {
    const out: Mark[] = [], measured: [number, Mark][] = [], when = (t: number) => ` ${new Date(t).toLocaleString(lang.value, { weekday: 'short', hour: '2-digit' })}`;
    if (!d) return out;
    if (c.kinds.includes('pressure') && situation) for (const p of pressures(situation.text)) out.push({
      at: p.at, line: p.to, size: [44, 44], class: `wxp ${p.high ? 'high' : 'low'}`, html: `<b>${p.high ? 'H' : lang.value === 'de' ? 'T' : 'L'}</b><small>${p.value}</small>`, name: `${p.high ? 'H' : 'L'} ${p.value} hPa`,
      popup: () => box(line('strong', `${say(p.text)}.`), line('small', `${tr('lyReceived')} ${stamp(situation.time)} (${ago(situation.time)})`), line('p', `${tr('lyAbout')}${p.to ? ` ${tr('lyMoves')}` : ''}`)),
    });
    if (c.kinds.includes('warnings') && warned) for (const w of warned.list.filter((x) => !x.none)) {
      const at = coastAt(w.place), f = strongest(w.text);
      if (at) out.push({ at, size: [34, 30], class: `wxw ${level(f)}`, html: '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="M12 2 23 22H1ZM11 9v6h2V9Zm0 8v2h2v-2Z"/></svg>', text: f ? String(f) : '', name: say(w.place), popup: () => box(line('strong', say(w.place)), line('p', say(w.text)), line('small', `${tr('lyReceived')} ${stamp(warned.time)} (${ago(warned.time)})`), time - warned.time > 3.5 * HOUR && line('small', tr('lyOldWarning'), 'bad')) });
    }
    // Amateurs measure for the region: what was heard some time ago stands there like a report, and the newest comes first.
    if (c.kinds.includes('stations')) for (const a of regional) {
      const old = time - a.time > 6 * HOUR;
      measured.push([a.time, { at: [a.lat, a.lon], size: [old ? 98 : 54, 28], class: `wxs ${old ? 'old' : ''}`, html: '<i class="dot"></i>', text: `${Math.round(a.temp) + 0}°${old ? when(a.time) : ''}`, name: a.source, popup: () => box(line('strong', a.source), line('p', airText(a)), line('small', tr('lyAmateur')), line('small', `${tr('lyMeasured')} ${stamp(a.time)} (${ago(a.time)})`, old ? 'bad' : '')) }]);
    }
    if (c.kinds.includes('stations')) for (const o of d.observed) {
      const at = stationAt(o.place), old = time - o.time > 6 * HOUR;
      if (!at || time - o.time > 36 * HOUR) continue;
      measured.push([o.time, { at, size: [old ? 98 : 54, 28], class: `wxs ${old ? 'old' : ''}`, html: arrow(bearing(o.wind)), text: `${o.temp ?? '–'}°${old ? when(o.time) : ''}`, name: say(o.place), popup: () => box(line('strong', say(o.place).replace(/(^|[ ./-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())),
        line('p', [o.temp !== null && `${o.temp} °C`, o.force !== null && `${tr('wxWind')} ${say(o.wind ?? '')} ${o.force}`, o.pressure !== null && `${o.pressure} hPa`, o.sky && say(o.sky)].filter(Boolean).join(', ')), line('small', `${tr('lyMeasured')} ${stamp(o.time)} (${ago(o.time)})`, old ? 'bad' : '')) }]);
    }
    out.push(...measured.sort((a, b) => b[0] - a[0]).map((x) => x[1]));
    for (const { s, x } of winds) {
      const f = Math.max(x.force?.[1] ?? 0, x.gusts?.[1] ?? 0);
      out.push({ at: [s.lat, s.lon], size: [46, 34], class: `wxa ${level(f)}`, html: arrow(x.from), text: span(x.force).replace('?', ''), name: seaName(s, lang.value), popup: () => box(line('strong', seaName(s, lang.value)),
        line('p', [`${tr('wxWind')} ${x.wind ? wind(x.wind) : ''} ${span(x.force)}`, x.gusts && `${tr('wxGusts')} ${span(x.gusts)}`, x.wave !== null && `${tr('wxWaves')} ${num(x.wave)} m`].filter(Boolean).join(', ')), line('small', `${tr('lyFor')} ${stamp(x.time)}, ${tr('lyReceived')} ${stamp(x.seen)}`)) });
    }
    return out;
  }, [d, c.kinds, winds, time, lang.value, regional.map((a) => a.source + a.time).join()]);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m || !marks.length) return;
    const g = L.layerGroup().addTo(m), have = new Map<Mark, L.Layer[]>();
    /** The important ones come first; what would cover them waits until there is more room. */
    const draw = () => {
      const taken: [number, number, number, number][] = [], view = m.getBounds().pad(0.2);
      for (const k of marks) {
        const p = m.latLngToLayerPoint(k.at), [w, h] = k.size, r: [number, number, number, number] = [p.x - w / 2, p.y - h / 2, p.x + w / 2, p.y + h / 2];
        const fits = view.contains(k.at) && !taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]), old = have.get(k);
        if (fits) taken.push(r);
        if (!fits) { old?.forEach((l) => l.remove()); have.delete(k); continue; }
        if (old) continue;
        const i = L.marker(k.at, { pane: 'weather', title: k.name, icon: L.divIcon({ className: `wx ${k.class}`, html: `${k.html}<span></span>`, iconSize: k.size }) }).bindPopup(k.popup, { minWidth: 190, maxWidth: 290, autoPanPadding: [16, 60] }).addTo(g);
        i.getElement()!.querySelector('span')!.textContent = k.text ?? '';
        have.set(k, k.line ? [i, L.polyline([k.at, k.line], { pane: 'weather', renderer: lines, color: k.class.includes('high') ? '#2f6fd0' : '#c8372d', weight: 2, opacity: 0.8, dashArray: '3 7', interactive: false }).addTo(g)] : [i]);
      }
    };
    const lines = L.svg({ pane: 'weather' });
    draw();
    m.on('moveend', draw);
    // A map that is gone has no panes left, and nothing on it to take away.
    return () => { m.off('moveend', draw); if (m.getPane('weather')) { g.remove(); lines.remove(); } };
  }, [ready, marks]);

  const seen = winds.map((w) => w.x.seen), flip = (k: Kind) => change({ kinds: c.kinds.includes(k) ? c.kinds.filter((x) => x !== k) : [...c.kinds, k] });
  const times = (<>
    {c.picture && pass && <p><b>{title(c.picture)}:</b> {stamp(pass.time)} ({ago(pass.time)}), {pass.name}</p>}
    {c.kinds.includes('wind') && d && <p><b>{tr('lyWindOf')}:</b> {seen.length ? `${tr('lyFor')} ${stamp(target)}, ${tr('lyReceived')} ${stamp(Math.max(...seen))}` : tr('lyNoWind')}</p>}
    {c.kinds.includes('warnings') && warned && <p><b>{tr('lyWarnings')}:</b> {tr('lyReceived')} {stamp(warned.time)} ({ago(warned.time)})</p>}
    {c.kinds.includes('pressure') && situation && <p><b>{tr('lySituation')}:</b> {tr('lyReceived')} {stamp(situation.time)} ({ago(situation.time)})</p>}
  </>);
  const slide = (name: Key, value: number, set: (v: number) => void) => <label class="slide">{tr(name)}<input type="range" min={0} max={100} step={5} value={value} onInput={(e) => set(Number(e.currentTarget.value))} /><output>{value} %</output></label>;
  // On the map only the age; the times are in the panel.
  const old = [
    rained !== null && rainAge(rained, now, until === null),
    use && c.picture && pass && [title(c.picture), since(pass.time, now)],
    use && c.kinds.includes('wind') && seen.length > 0 && [tr('lyWindOf'), since(Math.max(...seen), now) + (ahead.value ? ` · +${ahead.value} h` : '')],
    use && c.kinds.includes('warnings') && warned && [tr('lyWarnings'), since(warned.time, now)],
    use && c.kinds.includes('pressure') && situation && [tr('lySituation'), since(situation.time, now)],
  ].filter(Boolean) as [string, string][];
  if (!open.value) return old.length ? <div class={`maplegend ${timeline.value ? 'raised' : ''}`} title={tr('lyAge')}>{old.map(([a, b]) => <p key={a}><b>{a}:</b> {b}</p>)}</div> : null;
  return (
    <section class="maplayers panel" aria-label={tr('lyTitle')}>
      <div class="title"><h2>{tr('lyTitle')}</h2><button class="link" aria-label={tr('close')} onClick={() => (open.value = false)}>✕</button></div>
      <h3>{tr('grTitle')}</h3>
      <div class="chips">{GROUNDS.filter(([g]) => g !== 'offline' || offline.value.area).map(([g, name]) => <button key={g} class="chip" aria-pressed={ground.value === g} onClick={() => (ground.value = g)}>{tr(name)}</button>)}</div>
      {shownGround.value && shownGround.value !== ground.value && <p class="muted"><small>{tr('grInstead')}</small></p>}
      {shownGround.value !== 'outline' && slide('lyGround', c.ground, (v) => change({ ground: v }))}
      {use && <><h3>{tr('satPictures')}</h3>
      <div class="chips"><button class="chip" aria-pressed={!c.picture} onClick={() => change({ picture: null })}>{tr('lyNone')}</button>{LAYERS.filter((l) => passes.some((p) => p.layers[l])).map((l) => <button key={l} class="chip" aria-pressed={c.picture === l} onClick={() => change({ picture: l })}>{title(l)}</button>)}</div>
      {c.picture && <><p class="muted"><small>{pass ? `${tr('lyTaken')} ${stamp(pass.time)} (${ago(pass.time)}), ${pass.name}` : tr('lyNoPicture')}</small></p>{slide('lyPicture', c.opacity, (v) => change({ opacity: v }))}</>}
      </>}
      <RainPanel seen={rained} live={until === null} />
      {use && <><h3>{tr('lyReports')}</h3>
      {KINDS.map(([k, name]) => <label key={k} class="check"><input type="checkbox" checked={c.kinds.includes(k)} onChange={() => flip(k)} />{tr(name)}</label>)}
      {c.kinds.length > 0 && slide('lyWeather', c.weather, (v) => change({ weather: v }))}
      {c.kinds.includes('wind') && <><label class="slide">{tr('lyTime')}<input type="range" min={0} max={72} step={6} value={ahead.value} aria-valuetext={stamp(target)} onInput={(e) => (ahead.value = Number(e.currentTarget.value))} /><output>{ahead.value ? `+${ahead.value} h` : tr('lyNow')}</output></label><p class="muted"><small>{tr('lyLegend')}</small></p></>}
      <div class="times">{times}</div></>}
      {kinds.length > 0 && <label class="check"><input type="checkbox" checked={pulse.value} onChange={() => (pulse.value = !pulse.value)} />{tr('lyPulse')}</label>}
      {kinds.length > 0 && <><h3>{tr('lyStrength')}</h3>{kinds.map(([k, name]) => <label key={k} class="slide">{name}<input type="range" min={0} max={100} step={5} value={strengthOf(k) * 100} onInput={(e) => (strength.value = { ...strength.value, [k]: Number(e.currentTarget.value) })} /><output>{Math.round(strengthOf(k) * 100)} %</output></label>)}</>}
    </section>
  );
}
