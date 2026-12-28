// Ways through a LoRa network on the map. At first only the most frequent way from every important station to this one;
// pointing at a station shows its own ways and from whom it takes packets.
import { effect } from '@preact/signals';
import L from 'leaflet';
import { useEffect } from 'preact/hooks';
import { meshPick, meshWays } from './focus';
import { lang, tr } from './i18n';
import { network, percent, type Flow, type Report, type Who } from './network';
import { every } from './poll';
import { api, info, say } from './state';
import { NETS } from './symbols';
import { legs, main, type Leg } from './ways';

type At = [number, number];
/** Colour of the ways to this station, the one of its mark. */
const HERE = '#ffb24a';

const placed = <T extends Who>(w: T): w is T & { lat: number; lon: number } => w.lat != null && w.lon != null && !w.several && w.sure !== false;
/** Links between stations that are known for certain and have a place, the busiest last so that they lie on top. */
export function drawable(r: Pick<Report, 'links'>) {
  const v = r.links.filter((l) => placed(l.a) && placed(l.b)), top = Math.max(1, ...v.map((l) => l.packets));
  return v.map((l) => ({ ...l, part: Math.sqrt(l.packets / top) })).reverse();
}
const line = (tag: string, s: string) => { const e = document.createElement(tag); e.textContent = s; return e; };
const name = (w: Who) => w.name || w.id || w.mark;
let known: Flow[] = [], neighbours: Report['links'] = [];
/** What is known about the ways of a station, for its window. */
export function wayInfo(id: string): HTMLElement[] {
  const s = known.find((x) => x.id === id), n = (v: number) => v.toLocaleString(lang.value);
  if (!s) {
    const v = neighbours.flatMap((l) => (l.a.id === id ? [l.b] : l.b.id === id ? [l.a] : []));
    return [line('small', v.length ? `${tr('meLinked')}: ${v.slice(0, 8).map(name).join(', ')}` : tr('meNoWay'))];
  }
  const { way, count } = s.ways[0], out = line('small', ''), mark = (c: string) => { const e = line('i', ''); e.className = 'key'; e.style.background = c; return e; };
  out.append(mark(HERE), `${tr('meUsual')}: ${[...way.map((i) => (i === null ? '?' : name(known[i]))), tr('meHere')].join(' → ')} (${n(count)} ${tr('meOf')} ${n(s.count)})`);
  if (!s.from.length) return [out];
  const from = line('small', '');
  from.append(mark(NETS[network.value]?.hue ?? '#7aa2ff'), `${tr('meTakes')}: ${s.from.slice(0, 5).map(([i]) => name(known[i])).join(', ')}${s.from.length > 5 ? ` + ${s.from.length - 5}` : ''}`);
  return [out, from];
}
/** Shows the ways of a station while the pointer is on its mark, and for as long as its window is open. */
export function pointed(m: L.Layer, id: string, net: string) {
  const mine = () => meshWays.peek() && network.peek() === net, leave = () => { if (meshPick.peek()?.id === id) meshPick.value = null; };
  return m.on('mouseover', () => { if (mine() && !meshPick.peek()?.held) meshPick.value = { id, held: false }; })
    .on('mouseout', () => { if (!meshPick.peek()?.held) leave(); })
    .on('popupopen', () => { if (mine()) meshPick.value = { id, held: true }; })
    .on('popupclose remove', leave);
}

export function useMeshWays(map: { current: L.Map | null }, minutes: number | null | undefined) {
  const on = meshWays.value, net = network.value;
  useEffect(() => {
    const m = map.current;
    if (!on || !m) return;
    // Stations lie above the other marks, so that they can be reached; the lines below.
    if (!m.getPane('ways')) m.createPane('ways').style.zIndex = '610';
    const low = L.svg({ padding: 0.5 }), high = L.svg({ padding: 0.5, pane: 'ways' }), g = L.layerGroup().addTo(m), shown = L.layerGroup().addTo(m), names = L.layerGroup().addTo(m);
    const hue = NETS[net]?.hue ?? '#7aa2ff', p = info.value?.position, home: At | null = p?.lat != null && p.lon != null ? [p.lat, p.lon] : null;
    const at = (i: number): At | null => (i < 0 ? home : [known[i].lat!, known[i].lon!]);
    const size = (s: Flow) => 5 + 11 * Math.sqrt(s.share / Math.max(1e-9, ...known.map((x) => x.share)));
    let live = true, first = true, base: { l: L.Path; opacity: number }[] = [], dots = new Map<number, L.CircleMarker>();
    m.getContainer().classList.add('ways');

    const stroke = (l: Leg, o: L.PolylineOptions, to: L.LayerGroup) => {
      const a = at(l.from), b = at(l.to);
      return a && b ? L.polyline([a, b], { interactive: false, dashArray: l.gap ? '2 9' : undefined, ...o }).addTo(to) : null;
    };
    /** Names beside the marks, as far as there is room. */
    const label = (v: number[]) => {
      names.clearLayers();
      const taken: [number, number, number][] = [];
      for (const i of v) {
        const s = known[i], text = [...name(s)], short = text.length > 24 ? `${text.slice(0, 23).join('')}…` : text.join(''), q = m.latLngToContainerPoint(at(i)!), x = q.x + size(s) + 4, w = 12 + 6.6 * [...short].length;
        if (taken.some(([a, b, c]) => Math.abs(b - q.y) < 21 && x < a + c && a < x + w)) continue;
        taken.push([x, q.y, w]);
        L.tooltip({ permanent: true, direction: 'right', offset: [size(s) - 2, 0], className: 'wayname', opacity: 1 }).setLatLng(at(i)!).setContent(line('span', short)).addTo(names);
      }
    };
    const paint = () => {
      const pick = meshPick.value, i = pick ? known.findIndex((s) => s.id === pick.id) : -1, s = known[i];
      shown.clearLayers();
      const links = pick && !s ? drawable({ links: neighbours }).filter((l) => l.a.id === pick.id || l.b.id === pick.id) : [], some = !!s || links.length > 0, used = new Set<number>([i]);
      for (const x of base) x.l.setStyle({ opacity: some ? 0.1 : x.opacity });
      for (const l of links) L.polyline([[l.a.lat!, l.a.lon!], [l.b.lat!, l.b.lon!]], { renderer: high, interactive: false, color: hue, weight: 4 }).addTo(shown);
      if (s) {
        for (const [a, c] of [...s.from].reverse()) { used.add(a); stroke({ from: a, to: i, gap: false }, { renderer: high, color: hue, weight: 1.5 + 3 * Math.sqrt(c / s.from[0][1]), opacity: 0.8 }, shown); }
        // The most frequent way on top, on a dark edge that sets it off.
        for (const [k, w] of [...s.ways.entries()].reverse()) for (const l of legs(i, w.way)) {
          if (l.to >= 0) used.add(l.to);
          if (!k) stroke(l, { renderer: high, color: '#14191b', weight: 9, opacity: 0.6, dashArray: undefined }, shown);
          stroke(l, { renderer: high, color: HERE, weight: k ? 2 : 5, opacity: k ? 0.75 : 1 }, shown);
        }
      }
      shown.eachLayer((l) => (l as L.Path).bringToBack());
      // Sent to the back one after the other they lie the wrong way round, so once more.
      for (const l of shown.getLayers().reverse()) (l as L.Path).bringToBack();
      for (const [k, d] of dots) {
        const lit = used.has(k), quiet = !d.options.className;
        d.setStyle({ opacity: some ? (lit ? 1 : 0.15) : quiet ? 0.45 : 1, fillOpacity: some ? (lit ? 1 : 0.1) : quiet ? 0.3 : 0.9 });
      }
      label(s ? [...new Set(s.ways[0].way.filter((n): n is number => n !== null && n !== i))] : some ? [] : main(known).map((x) => known.indexOf(x)).sort((a, b) => known[b].share - known[a].share).slice(0, 14));
    };

    const load = async () => {
      const r = await api<Report>('GET', `/mesh/report?net=${net}&minutes=${Math.min(20160, Math.max(1440, minutes ?? 0))}`).catch((e) => { say(e.message); return null; });
      // Somebody is looking at a station.
      if (!live || !r || (!first && meshPick.peek())) return;
      g.clearLayers();
      base = [];
      dots = new Map();
      known = r.flow ?? [];
      // Networks whose packets do not name their way only tell about neighbours.
      neighbours = net === 'meshcore' ? [] : r.links;
      const lines = drawable({ links: neighbours }), v = main(known), top = Math.max(1, ...v.map((s) => s.ways[0].count));
      for (const l of lines) {
        const a = l.a as Who & { lat: number; lon: number }, b = l.b as typeof a, opacity = 0.3 + 0.4 * l.part;
        base.push({ opacity, l: L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { renderer: low, color: hue, weight: 1.5 + 4 * l.part, opacity })
          .bindPopup(() => { const d = document.createElement('div'); d.className = 'details'; d.append(line('strong', `${name(a)} ↔ ${name(b)}`), line('p', `${l.packets.toLocaleString(lang.value)} ${tr('mePackets')}, ${Math.round(m.distance([a.lat, a.lon], [b.lat, b.lon]) / 1000)} km`)); return d; }).addTo(g) });
      }
      for (const [i, s] of [...v.entries()].reverse()) {
        const part = Math.sqrt(s.ways[0].count / top), opacity = 0.45 + 0.45 * part, l = stroke(legs(i, s.ways[0].way)[0], { renderer: low, color: hue, weight: 1.5 + 6 * part, opacity }, g);
        if (l) base.push({ l, opacity });
      }
      for (const [i, s] of [...known.entries()].reverse()) {
        const large = i < v.length, tip = { direction: 'top' as const }, fill = () => { const d = document.createElement('div'); d.className = 'details'; d.append(line('strong', name(s))); if (s.share > 0) d.append(line('p', `${percent(s.share)} ${tr('meOfWays')}`)); d.append(...wayInfo(s.id!)); return d; };
        // A wider ring that is not seen makes it easier to hit.
        const reach = L.circleMarker(at(i)!, { renderer: high, radius: large ? size(s) + 5 : 8, stroke: false, fillOpacity: 0 });
        const dot = L.circleMarker(at(i)!, { renderer: high, radius: large ? size(s) : 3.5, color: large ? '#14191b' : hue, weight: large ? 1.5 : 1, fillColor: hue, className: large ? 'main' : '' });
        for (const x of [reach, dot]) pointed(x, s.id!, net).bindTooltip(name(s), tip).bindPopup(fill, { maxWidth: 290, autoPanPadding: [16, 60] }).addTo(g);
        dots.set(i, dot);
      }
      for (const [, d] of [...dots].reverse()) d.bringToFront();
      if (!lines.length && !known.length) say(tr('meNoWays'));
      // From far away the network would be one spot.
      else if (first && m.getZoom() < 8) m.fitBounds(L.latLngBounds([...lines.flatMap((l) => [l.a, l.b]).map((s): At => [s.lat!, s.lon!]), ...(v.length ? v : known).map((s): At => [s.lat!, s.lon!]), ...(home ? [home] : [])]).pad(0.1), { maxZoom: 11 });
      first = false;
      paint();
    };
    void load();
    const t = every(120_000, load), end = effect(() => { void meshPick.value; paint(); });
    m.on('zoomend', paint);
    return () => { live = false; t(); end(); m.off('zoomend', paint); known = []; neighbours = []; for (const x of [g, shown, names, low, high]) x.remove(); meshPick.value = null; m.getContainer().classList.remove('ways'); };
  }, [on, net, minutes, lang.value]);
}
