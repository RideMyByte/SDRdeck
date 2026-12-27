import { serverNow } from './clock';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { signal } from '@preact/signals';
import { beaconMode, type Station } from './markers';
import { Icon, NETS, PATHS, symbolOf, type Symbol } from './symbols';
import { useEffect, useRef } from 'preact/hooks';
import { distanceTo, HUE, hueOf } from './events';
import { dataMode, square, type Mode } from './bands';
import type { Call } from './calls';
import { focus, mapMinutes as minutes, mapUntil as until, timeline } from './focus';
import { SPANS, spanName, Timeline } from './timeline';
import { ago, freqText, kmText } from './format';
import { category, lang, tr } from './i18n';
import { LayerChip, Layers } from './layers';
import { api, events, hear, info, tiles } from './state';
import { every } from './poll';

interface Pos { category: string; source: string; name: string | null; lat: number; lon: number; alt: number | null; time: number; freq: number | null; text: string; locator?: string | null; course?: number | null; speed?: number | null; symbol?: string | null; net?: string | null; decoder?: string; /** Newest first, each with its time. */ track: [number, number, number][] }
/** Lines of a track; a longer silence, such as between two flights, and jumps from wrong positions are not bridged. */
const legs = (t: Pos['track']) => t.reduce<L.LatLngTuple[][]>((v, p, i) => { if (i && t[i - 1][2] - p[2] < 30 * 60_000 && Math.hypot(t[i - 1][0] - p[0], t[i - 1][1] - p[1]) < 5) v.at(-1)!.push([p[0], p[1]]); else v.push([[p[0], p[1]]]); return v; }, []);
/** Above this number, older ones become plain dots, which are drawn much faster. */
const MANY = 600;
type Site = Station & { lat: number; lon: number };
/** What is drawn for one thing; `item` is what it shows. */
interface Shape { item: unknown; layers: L.Layer[]; list?: Pos[] }
/** Every LoRa network is a kind of its own. */
const kindOf = (p: Pos) => (p.category === 'mesh' && p.net ? `mesh:${p.net}` : p.category);
const kindName = (k: string) => NETS[k.split(':')[1]]?.name ?? category(k);
const hiddenCats = signal<Set<string>>(new Set());
/** Show everybody from the call sign book instead of the latest positions. */
const book = signal(false);
const people = signal<Call[]>([]);
/** The built-in map is shown instead of map images. */
const outlined = signal(false);
const places = signal<Map<string, Pos>>(new Map());
/** Repeaters and radio beacons around the receiver. */
const fixed = signal(false);
const sites = signal<Site[]>([]);
/** The part of the map to come back to. */
let last: { center: L.LatLng; zoom: number } | null = null;

const by = <T,>(v: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of v) { const k = key(x), l = m.get(k); if (l) l.push(x); else m.set(k, [x]); } return m; };
/** Built from text nodes, because much of it comes from the air. */
const line = (tag: string, s: string) => { const e = document.createElement(tag); e.textContent = s; return e; };
const svg = (s: Symbol) => `<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="${PATHS[s]}"/></svg>`;
const badge = (s: Symbol, color: string, n: number, size = '') => L.divIcon({ className: `mark ${size}`, html: `<i style="--hue:${color}">${svg(s)}</i><b>${n > 1 ? n : ''}</b>`, iconSize: [28, 28] });
/** Direction of travel: reported, otherwise from the last two places. */
function course(p: Pos): number | null {
  if (p.course != null) return p.course;
  const [a, b] = p.track;
  if (!b || (a[0] === b[0] && a[1] === b[1])) return null;
  return (Math.atan2((a[1] - b[1]) * Math.cos((a[0] * Math.PI) / 180), a[0] - b[0]) * 180) / Math.PI;
}
const turns = (s: Symbol) => s === 'aircraft' || s === 'ship';
function icon(p: Pos) {
  const s = symbolOf(p.category, p.symbol, p.net), color = hueOf(p.category, p.net);
  return turns(s) ? L.divIcon({ className: 'mark free', html: `<i style="--hue:${color};transform:rotate(${Math.round(course(p) ?? 0)}deg)">${svg(s)}</i>`, iconSize: [30, 30] }) : badge(s, color, 1);
}
function turn(m: L.Marker, p: Pos) {
  const e = m.getElement()?.querySelector('i'), c = course(p);
  if (e && c != null && turns(symbolOf(p.category, p.symbol))) e.style.transform = `rotate(${Math.round(c)}deg)`;
}
function tuner(f: number, m?: Mode) {
  const b = line('button', `▶ ${freqText(f)}`);
  b.className = 'chip';
  b.onclick = () => { hear(f, m ?? dataMode(f)); location.hash = '#/listen'; };
  return b;
}
/** Everything known about a moving or sending station, as a small table. */
function details(d: HTMLElement, p: Pos) {
  const km = distanceTo(p), c = course(p), t = document.createElement('dl');
  const row = (name: string, v: string | null) => { if (v) t.append(line('dt', name), line('dd', v)); };
  const moving = p.category === 'aircraft' || p.category === 'ship' || (p.speed ?? 0) > 0;
  d.append(line('strong', p.name ?? p.source));
  if (p.name && p.name !== p.source) row(tr('identifier'), p.source);
  row(tr('kind'), kindName(kindOf(p)));
  if (p.alt != null) row(tr('altitude'), `${Math.round(p.alt).toLocaleString(lang.value)} m`);
  if (p.speed != null && moving) row(tr('speed'), `${Math.round(p.speed)} ${p.category === 'ship' || p.category === 'aircraft' ? 'kn' : 'km/h'}`);
  if (c != null && moving) row(tr('course'), `${Math.round((c + 360) % 360)}°`);
  if (km != null) row(tr('distance'), kmText(km));
  row(tr('lastHeard'), ago(p.time));
  d.append(t);
  if (p.category !== 'aircraft' && p.category !== 'ship') d.append(line('p', p.text));
  if (p.freq && p.category !== 'aircraft' && p.category !== 'ship') d.append(tuner(p.freq));
}
/** A window that stays open and renews what it says, until it is closed. */
function window_<T extends L.Layer>(m: T, fill: (d: HTMLElement) => void) {
  const d = document.createElement('div');
  d.className = 'details';
  const draw = () => { d.replaceChildren(); fill(d); };
  let timer = 0;
  m.bindPopup(d, { minWidth: 190, maxWidth: 290, autoPanPadding: [16, 60] });
  m.on('popupopen', () => {
    draw();
    m.getPopup()!.update();
    // Move the map once to make room, but do not follow an aircraft around.
    m.getPopup()!.options.autoPan = false;
    clearInterval(timer);
    timer = window.setInterval(draw, 1000);
  });
  m.on('popupclose remove', () => { clearInterval(timer); m.getPopup()!.options.autoPan = true; });
  return m;
}

/** A locator names an area, not a place, so the area is coloured and nothing stands in it. More stations colour it more. */
const shade = (n: number): L.PathOptions => ({ weight: 1, opacity: 0.6, fillOpacity: Math.min(0.5, 0.16 + 0.07 * Math.log2(n)) });
function area(sq: [[number, number], [number, number]], color: string, count: () => number, title: () => string, fill: (d: HTMLElement) => void) {
  const r = window_(L.rectangle(sq, { color, ...shade(count()) }), fill);
  r.on('popupopen', () => r.setStyle({ weight: 2, opacity: 1 })).on('popupclose', () => r.setStyle(shade(count())));
  return r.bindTooltip(title, { sticky: true });
}
/** The small squares lie inside the large ones and have to be reached. */
const large = (a: [string, unknown], b: [string, unknown]) => a[0].length - b[0].length;
const stations = (name: string, n: number) => `${name} · ${n} ${tr(n === 1 ? 'stationOne' : 'stationMany')}`;

export function MapPage() {
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const map = useRef<L.Map | null>(null);
  const shapes = useRef(new Map<string, Shape>());

  useEffect(() => {
    const p = info.value?.position, home: [number, number] | null = p?.lat != null && p.lon != null ? [p.lat, p.lon] : null;
    const m = L.map(box.current!, { center: focus.value ?? last?.center ?? home ?? [50, 10], zoom: focus.value ? 10 : last?.zoom ?? (home ? 7 : 4), preferCanvas: true, minZoom: 2, worldCopyJump: true });
    map.current = m;
    m.on('moveend', () => (last = { center: m.getCenter(), zoom: m.getZoom() }));
    let gone = false;
    const outline = async () => {
      const [world, topo] = await Promise.all([import('world-atlas/countries-50m.json'), import('topojson-client')]);
      if (gone) return;
      outlined.value = true;
      const t = world.default as any;
      L.geoJSON(topo.feature(t, t.objects.countries) as any, { interactive: false, style: { color: '#7f9294', weight: 1, fillColor: '#32444a', fillOpacity: 0.5 }, attribution: 'Natural Earth' }).addTo(m).bringToBack();
    };
    if (tiles.value) {
      const t = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(m);
      // Without internet fall back to the built-in outlines.
      t.once('tileerror', () => { if (!gone) { t.remove(); void outline(); } });
    } else void outline();
    L.control.scale({ imperial: false }).addTo(m);
    if (home) {
      L.marker(home, { icon: L.divIcon({ className: 'mark home', html: `<i>${svg('tower')}</i>`, iconSize: [32, 32] }), zIndexOffset: 1000 }).bindTooltip(info.value!.name, { direction: 'top', offset: [0, -16] }).addTo(m);
      for (const r of [50, 100, 200, 400]) L.circle(home, { radius: r * 1000, color: '#ffb24a', weight: 1, opacity: 0.35, fill: false, interactive: false }).addTo(m);
    }
    layer.current = L.layerGroup().addTo(m);
    focus.value = null;
    // After a change of size Leaflet reports a move a little later, even if the map is gone by then.
    return () => { gone = true; outlined.value = false; shapes.current.clear(); m.off('moveend'); m.remove(); };
  }, []);

  // Place names for the outline map, the largest ones in view.
  useEffect(() => {
    const m = map.current!;
    if (!m) return;
    const g = L.layerGroup().addTo(m);
    let timer = 0, run = 0;
    const draw = () => {
      clearTimeout(timer);
      timer = window.setTimeout(async () => {
        if (!outlined.value) return void g.clearLayers();
        const b = m.getBounds(), n = ++run;
        const v = await api<[string, number, number][]>('GET', `/places?south=${b.getSouth()}&north=${b.getNorth()}&west=${b.getWest()}&east=${b.getEast()}`).catch(() => []);
        if (n !== run) return;
        g.clearLayers();
        const taken: L.Point[] = [];
        for (const [name, lat, lon] of v) {
          const p = m.latLngToContainerPoint([lat, lon]);
          if (taken.some((t) => Math.abs(t.x - p.x) < 90 && Math.abs(t.y - p.y) < 24)) continue;
          taken.push(p);
          L.marker([lat, lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'place', html: '', iconSize: [0, 0] }) }).addTo(g).getElement()!.textContent = name;
        }
      }, 150);
    };
    m.on('moveend', draw);
    const end = outlined.subscribe(draw);
    return () => { end(); clearTimeout(timer); run = -1; };
  }, []);

  useEffect(() => {
    let on = true;
    const load = () => api<Pos[]>('GET', until.value === null ? `/positions?minutes=${minutes.value}` : `/positions?minutes=${minutes.value}&until=${Math.round(until.value)}`).then((v) => { if (on) places.value = new Map(v.map((p) => {
      // Keep what did not change, so that it is not touched on the map.
      const key = `${p.category}|${p.source}`, old = places.peek().get(key);
      return [key, old && old.time === p.time && old.track.length >= p.track.length && until.peek() === null ? old : p];
    })); }).catch(() => {});
    void load();
    // The past stays as it is, and a long time is a lot of data.
    const t = until.value === null ? every(minutes.value > 1440 ? 300_000 : 60_000, load) : () => {};
    return () => { on = false; t(); };
  }, [minutes.value, until.value]);

  useEffect(() => { if (book.value) void api<Call[]>('GET', '/calls?limit=5000').then((v) => (people.value = v.filter((c) => c.lat != null && c.place !== 'country'))).catch(() => {}); }, [book.value]);

  useEffect(() => { if (fixed.value) void Promise.all([[10e3, 118e6], [28e6, 2e9]].map(([a, b]) => api<Site[]>('GET', `/stations?low=${a}&high=${b}`))).then(([a, b]) => (sites.value = [...a.filter((s) => s.source === 'beacon'), ...b.filter((s) => s.source === 'repeater')])).catch(() => {}); }, [fixed.value]);

  // Live updates between the full reloads.
  useEffect(() => events.subscribe((v) => {
    const e = v[0];
    if (until.peek() !== null || !e || e.lat == null || e.lon == null || !e.source || !e.valid) return;
    const key = `${e.category}|${e.source}`, old = places.peek().get(key);
    if (old && old.time >= e.time) return;
    const track: Pos['track'] = [[e.lat, e.lon, e.time], ...(old?.track ?? [])].slice(0, e.category === 'sonde' ? 2000 : 500) as Pos['track'];
    places.value = new Map(places.peek()).set(key, { ...e, locator: e.data?.locator, course: e.data?.course ?? e.data?.track, speed: e.data?.speed, symbol: e.data?.symbol ?? old?.symbol, net: e.data?.net ?? old?.net, source: e.source, lat: e.lat, lon: e.lon, track });
  }), []);

  const all = [...places.value.values()];
  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    const seen = new Set<string>(), hide = hiddenCats.value, oldest = minutes.value * 60_000;
    /** Take over what is already on the map. Drawing anew would close an open window. */
    const put = (key: string, item: unknown, make: () => L.Layer[], change?: (s: Shape) => void) => {
      seen.add(key);
      let shape = shapes.current.get(key);
      if (!shape) {
        shape = { item, layers: make() };
        shapes.current.set(key, shape);
        for (const l of shape.layers) l.addTo(g);
      } else if (shape.item !== item) { shape.item = item; change?.(shape); }
    };
    if (book.value) {
      const who = (d: HTMLElement, list: Call[]) => {
        for (const x of list.slice(0, 15)) d.append(line('small', `${x.call} ${x.name || x.person?.name || ''} · ${ago(x.last)}`));
        if (list.length > 15) d.append(line('small', `+ ${list.length - 15}`));
      };
      const vague = (c: Call) => c.place === 'square' || c.place === 'locator';
      for (const [name, list] of [...by(people.value.filter((c) => vague(c) && c.locator && square(c.locator)), (c) => c.locator!.toUpperCase())].sort(large))
        put(`q${name} ${list.length}`, 0, () => [area(square(name)!, HUE.spot, () => list.length, () => stations(name, list.length), (d) => {
          d.append(line('strong', stations(name, list.length)), line('p', tr('areaHint')));
          who(d, list);
        })]);
      for (const list of by(people.value.filter((c) => !vague(c)), (c) => `${c.lat!.toFixed(2)} ${c.lon!.toFixed(2)}`).values()) {
        const c = list[0];
        put(`b${c.lat} ${c.lon} ${list.length}`, 0, () => [window_(L.marker([c.lat!, c.lon!], { icon: badge('house', HUE.spot, list.length) }), (d) => {
          d.append(line('strong', c.person?.city || c.locator || c.country || ''), line('p', tr(`p_${c.place!}`)));
          who(d, list);
        })]);
      }
    } else {
      const areas = by(all.filter((p) => p.locator && square(p.locator) && !hide.has(kindOf(p))), (p) => p.locator!.toUpperCase());
      for (const [name, list] of [...areas].sort(large)) {
        const key = `a${name}`, now = () => shapes.current.get(key)?.list ?? list, color = hueOf(list[0].category, list[0].net);
        put(key, list.map((p) => `${p.source}${p.time}`).join(), () => [area(square(name)!, color, () => now().length, () => stations(name, now().length), (d) => {
          const v = now(), km = distanceTo(v[0]);
          d.append(line('strong', stations(name, v.length)), line('p', `${tr('areaHint')}${km != null ? ` ${tr('distance')} ≈ ${kmText(km)}` : ''}`));
          for (const p of [...v].sort((a, b) => b.time - a.time).slice(0, 12)) d.append(line('small', `${p.name ?? p.source} · ${ago(p.time)}${p.freq ? ` · ${freqText(p.freq)}` : ''}`));
          if (v.length > 12) d.append(line('small', `+ ${v.length - 12}`));
        })], ({ layers: [l] }) => { if (!l.isPopupOpen()) (l as L.Rectangle).setStyle(shade(list.length)); });
        shapes.current.get(key)!.list = list;
        // Squares that came later must not cover a smaller one.
        if (name.length > 4) (shapes.current.get(key)!.layers[0] as L.Rectangle).bringToFront();
      }
      const end = until.value ?? serverNow(), many = all.filter((p) => !p.locator && !hide.has(kindOf(p))).length > MANY;
      for (const p of all) {
        if (hide.has(kindOf(p)) || p.locator) continue;
        const dot = many && end - p.time > 3600e3, key = `p${kindOf(p)}|${p.source}${dot ? '|dot' : ''}`, color = hueOf(p.category, p.net);
        put(key, p, () => {
          const m = window_<L.Marker | L.CircleMarker>(dot ? L.circleMarker([p.lat, p.lon], { radius: 5, color, weight: 1, fillOpacity: 0.55 }) : L.marker([p.lat, p.lon], { icon: icon(p) }), (d) => details(d, (shapes.current.get(key)?.item ?? p) as Pos));
          m.bindTooltip(p.name ?? p.source, { direction: 'top', offset: [0, -14] });
          return [L.polyline(legs(p.track), { color, weight: 2, opacity: 0.55, interactive: false }), m];
        }, ({ layers: [track, m] }) => {
          (track as L.Polyline).setLatLngs(legs(p.track));
          (m as L.Marker).setLatLng([p.lat, p.lon]);
          turn(m as L.Marker, p);
        });
        const e = dot ? null : (shapes.current.get(key)!.layers[1] as L.Marker).getElement();
        // What was not heard for a while fades.
        if (e) e.style.opacity = String(1 - 0.6 * Math.min(1, Math.max(0, end - p.time) / oldest));
      }
      if (fixed.value) for (const s of sites.value) {
        put(`s${s.source}${s.name}${s.freq}`, 0, () => [window_(L.marker([s.lat, s.lon], { icon: badge(s.source === 'repeater' ? 'tower' : 'beacon', s.source === 'repeater' ? HUE.voice : HUE.beacon, 1, 'small'), zIndexOffset: -500 }), (d) => {
          d.append(line('strong', s.name), line('p', [tr(s.source === 'repeater' ? 'repeater' : 'c_beacon'), s.system, s.access, s.place].filter(Boolean).join(' · ')));
          d.append(line('small', `${kmText(s.km)}${s.input ? ` · ${tr('inputFreq')} ${freqText(s.input)}` : ''}`), tuner(s.freq, s.source === 'repeater' ? 'nfm' : beaconMode(s)));
        })]);
      }
    }
    for (const [key, x] of shapes.current) if (!seen.has(key)) {
      // Somebody is reading it; it goes when the window is closed.
      if (!book.value && x.layers.some((l) => l.isPopupOpen()) && !(x.list ? x.list.every((p) => hide.has(kindOf(p))) : hide.has(key.slice(1).split('|')[0]))) continue;
      for (const l of x.layers) l.remove();
      shapes.current.delete(key);
    }
  }, [places.value, hiddenCats.value, book.value, people.value, fixed.value, sites.value, lang.value, until.value]);

  const cats = [...new Set(all.map(kindOf))].sort();
  return (
    <div class="mapwrap">
      <div class="map" ref={box} />
      <div class="maptools">
        <select aria-label={tr('lastMinutes')} title={tr('lastMinutes')} disabled={book.value} value={until.value === null ? minutes.value : 0} onChange={(e) => { const m = Number(e.currentTarget.value); if (m) { until.value = null; minutes.value = m; } }}>
          {(until.value !== null || !SPANS.includes(minutes.value)) && <option value={until.value === null ? minutes.value : 0}>{until.value === null ? spanName(minutes.value) : tr('tlPast')}</option>}
          {SPANS.map((m) => <option key={m} value={m}>{spanName(m)}</option>)}
        </select>
        {!book.value && <button class="chip" aria-pressed={timeline.value} style={{ '--hue': 'var(--accent)' }} onClick={() => (timeline.value = !timeline.value)}><Icon of="clock" />{tr('tlTitle')}</button>}
        {!book.value && <LayerChip />}
        {!book.value && cats.map((c) => (
          <button key={c} class="chip" aria-pressed={!hiddenCats.value.has(c)} style={{ '--hue': hueOf(...(c.split(':') as [string, string?])) }} onClick={() => { const s = new Set(hiddenCats.value); if (!s.delete(c)) s.add(c); hiddenCats.value = s; }}>
            <Icon of={symbolOf(c.split(':')[0], null, c.split(':')[1])} />{kindName(c)} <small>{all.filter((p) => kindOf(p) === c).length}</small>
          </button>))}
        {!book.value && <button class="chip" aria-pressed={fixed.value} style={{ '--hue': HUE.voice }} onClick={() => (fixed.value = !fixed.value)}><Icon of="tower" />{tr('mapFixed')}</button>}
        {info.value?.user?.role !== 'guest' && <button class="chip" aria-pressed={book.value} style={{ '--hue': HUE.spot }} onClick={() => (book.value = !book.value)}><Icon of="house" />{tr('bookOnMap')}</button>}
      </div>
      {!book.value && <Layers map={map} until={until.value} outlined={outlined.value} />}
      {timeline.value && !book.value && <Timeline hidden={hiddenCats.value} />}
    </div>
  );
}
