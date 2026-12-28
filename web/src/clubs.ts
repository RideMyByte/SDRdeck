// Local clubs of radio amateurs on the map: where they are, on which frequencies they meet, and their pages.
import { signal } from '@preact/signals';
import L from 'leaflet';
import { useEffect } from 'preact/hooks';
import { HUE } from './events';
import { lang, tr } from './i18n';
import { badge, line, tuner, window_ } from './map';
import { api, stored } from './state';

export interface Club { code: string; name: string; lat: number; lon: number; freqs: number[]; since: number | null; link: string }
export const clubs = signal<Club[]>([]);
export const showClubs = stored<boolean>('mapClubs', false);
export const loadClubs = () => { if (!clubs.value.length) void api<Club[]>('GET', '/clubs').then((v) => (clubs.value = v)).catch(() => {}); };

/** Several clubs of one town share a mark. */
export function byTown(v: Club[]): Club[][] {
  const m = new Map<string, Club[]>();
  for (const c of v) { const k = `${c.lat.toFixed(2)} ${c.lon.toFixed(2)}`, l = m.get(k); if (l) l.push(c); else m.set(k, [c]); }
  return [...m.values()];
}
function fill(d: HTMLElement, list: Club[]) {
  for (const c of list) {
    d.append(line('strong', `${c.name} (${c.code})`));
    if (c.freqs.length) { const p = line('p', ''); p.className = 'chips'; p.append(...c.freqs.map((f) => tuner(f, 'nfm'))); d.append(p); } else d.append(line('small', tr('clNone')));
    if (c.since) d.append(line('small', `${tr('clOld')} ${c.since}${tr('clOldEnd')}`));
    if (c.link) { const a = line('a', tr('clPage')) as HTMLAnchorElement; a.href = c.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; const p = line('p', ''); p.append(a); d.append(p); }
  }
  d.append(line('small', tr('clPlace')));
}
export function useClubs(map: { current: L.Map | null }, on: boolean) {
  const v = clubs.value;
  useEffect(loadClubs, []);
  useEffect(() => {
    const m = map.current;
    if (!on || !m || !v.length) return;
    const g = L.layerGroup().addTo(m), towns = byTown(v);
    let near: boolean | null = null;
    // From far away hundreds of marks would cover the map; then they are dots.
    const draw = () => {
      if (near === m.getZoom() >= 9) return;
      near = m.getZoom() >= 9;
      g.clearLayers();
      for (const t of towns) {
        const at: [number, number] = [t[0].lat, t[0].lon], name = t.map((c) => `${c.name} (${c.code})`).join(', ');
        const mark = near ? L.marker(at, { icon: badge('person', HUE.spot, t.length, 'small'), zIndexOffset: -400, title: name }) : L.circleMarker(at, { radius: 4, color: HUE.spot, weight: 1.5, fillColor: HUE.spot, fillOpacity: t.some((c) => c.freqs.length) ? 0.6 : 0.15 }).bindTooltip(name, { direction: 'top' });
        window_(mark as L.Layer, (d) => fill(d, t)).addTo(g);
      }
    };
    draw();
    m.on('zoomend', draw);
    return () => { m.off('zoomend', draw); g.remove(); };
  }, [on, v, lang.value]);
}
