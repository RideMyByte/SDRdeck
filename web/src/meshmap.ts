// Ways through a LoRa network on the map: who hands packets on to whom, and the stations most of them pass.
import L from 'leaflet';
import { useEffect } from 'preact/hooks';
import { meshWays } from './focus';
import { lang, tr } from './i18n';
import { network, percent, type Report, type Who } from './network';
import { every } from './poll';
import { api, say } from './state';
import { NETS } from './symbols';

const placed = <T extends Who>(w: T): w is T & { lat: number; lon: number } => w.lat != null && w.lon != null && !w.several;
/** Links with both ends on the map, the busiest last so that they lie on top. */
export function drawable(r: Report) {
  const v = r.links.filter((l) => placed(l.a) && placed(l.b)), top = Math.max(1, ...v.map((l) => l.packets));
  return v.map((l) => ({ ...l, part: Math.sqrt(l.packets / top), sure: l.a.sure !== false && l.b.sure !== false })).reverse();
}
const line = (tag: string, s: string) => { const e = document.createElement(tag); e.textContent = s; return e; };
const box = (...v: HTMLElement[]) => { const d = document.createElement('div'); d.className = 'details'; d.append(...v); return d; };

export function useMeshWays(map: { current: L.Map | null }, minutes: number | null | undefined) {
  const on = meshWays.value, net = network.value;
  useEffect(() => {
    const m = map.current;
    if (!on || !m) return;
    // The other shapes share one canvas; a layer of its own stays on top and can be clicked.
    const over = L.svg({ padding: 0.5 }), g = L.layerGroup().addTo(m), hue = NETS[net]?.hue ?? '#7aa2ff', name = (w: Who) => `${w.name || w.id}${w.sure === false ? ' ?' : ''}`;
    let live = true, first = true;
    const load = async () => {
      const r = await api<Report>('GET', `/mesh/report?net=${net}&minutes=${Math.min(20160, Math.max(1440, minutes ?? 0))}`).catch((e) => { say(e.message); return null; });
      if (!live || !r) return;
      // Somebody is reading a window.
      let open = false;
      g.eachLayer((l) => { open ||= l.isPopupOpen(); });
      if (open) return;
      g.clearLayers();
      const lines = drawable(r);
      for (const l of lines) {
        const a = l.a as Who & { lat: number; lon: number }, b = l.b as typeof a;
        L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { renderer: over, color: hue, weight: 1.5 + 6 * l.part, opacity: 0.35 + 0.5 * l.part, dashArray: l.sure ? undefined : '4 7' })
          .bindPopup(() => box(line('strong', `${name(a)} ↔ ${name(b)}`), line('p', `${l.packets.toLocaleString(lang.value)} ${tr('mePackets')}, ${Math.round(m.distance([a.lat, a.lon], [b.lat, b.lon]) / 1000)} km`), ...(l.sure ? [] : [line('small', tr('meMaybe'))]))).addTo(g);
      }
      const top = Math.max(1e-9, ...r.important.map((s) => s.share)), known = r.important.filter(placed);
      for (const s of [...known].reverse())
        L.circleMarker([s.lat, s.lon], { renderer: over, radius: 4 + 12 * Math.sqrt(s.share / top), color: hue, weight: 2, fillColor: hue, fillOpacity: 0.35, dashArray: s.sure === false ? '3 4' : undefined })
          .bindTooltip(name(s), { direction: 'top' }).bindPopup(() => box(line('strong', name(s)), line('p', `${percent(s.share)} ${tr('meOfWays')} (${s.packets.toLocaleString(lang.value)})`), ...(s.sure === false ? [line('small', tr('meMaybe'))] : []))).addTo(g);
      if (!lines.length && !known.length) say(tr('meNoWays'));
      // From far away the network would be one spot.
      else if (first && m.getZoom() < 8) m.fitBounds(L.latLngBounds([...lines.flatMap((l) => [l.a, l.b]), ...known].map((s) => [s.lat!, s.lon!] as [number, number])).pad(0.1), { maxZoom: 11 });
      first = false;
    };
    void load();
    const t = every(120_000, load);
    return () => { live = false; t(); g.remove(); over.remove(); };
  }, [on, net, minutes, lang.value]);
}
