// What has just been heard stands out for a moment: a ring around the station, and the way of a LoRa packet to here.
import L from 'leaflet';
import { useEffect } from 'preact/hooks';
import { serverNow } from './clock';
import { HUE } from './events';
import { meshPick } from './focus';
import { every } from './poll';
import { info, passing, stored } from './state';
import { NETS } from './symbols';

export const pulse = stored<boolean>('mapPulse', true);
/** Seconds a ring stays. Aircraft send all the time, APRS stations every few minutes. */
const LASTS: Record<string, number> = { aircraft: 2, sonde: 4, ship: 5, mesh: 6, aprs: 30 };
export const lasts = (category: string) => (LASTS[category] ?? 10) * 1000;
/** Time that a message may take to get here before the ring is shortened. */
const LATE = 3000;
/** More rings at a time only cost battery. */
const MOST = 80;
export interface Place { category: string; source: string; time: number; lat: number; lon: number; locator?: string | null; net?: string | null }
type Ring = { m: L.Marker; end: number };

export function useLive(map: { current: L.Map | null }, on: boolean, places: Map<string, Place>, hue: (p: Place) => string, hidden: (kind: string) => boolean) {
  const run = on && pulse.value;
  // Everything of this hook hangs on the map, so that both effects share it.
  const of = (m: L.Map) => ((m as any).live ??= { rings: new Map<string, Ring>(), done: new Map<string, number>() }) as { rings: Map<string, Ring>; done: Map<string, number> };
  const ring = (m: L.Map, key: string, at: [number, number], color: string, ms: number, gone = 0) => {
    const { rings } = of(m);
    rings.get(key)?.m.remove();
    if (!rings.has(key) && rings.size >= MOST) return;
    const x = L.marker(at, { interactive: false, keyboard: false, zIndexOffset: -2000, icon: L.divIcon({ className: 'flash', html: '<i></i>', iconSize: [28, 28] }) }).addTo(m), e = x.getElement()!;
    e.dataset.of = key;
    e.style.setProperty('--hue', color);
    e.style.setProperty('--for', `${ms}ms`);
    e.style.animationDelay = `${-gone}ms`;
    rings.set(key, { m: x, end: Date.now() + ms - gone });
  };
  useEffect(() => {
    const m = map.current;
    if (!run || !m) return;
    const t = every(500, () => { const { rings } = of(m); for (const [k, r] of rings) if (r.end <= Date.now()) { r.m.remove(); rings.delete(k); } });
    return () => { t(); const { rings } = of(m); for (const r of rings.values()) r.m.remove(); rings.clear(); };
  }, [run]);
  useEffect(() => {
    const m = map.current;
    if (!run || !m || document.hidden) return;
    const { done } = of(m), now = serverNow();
    for (const [key, p] of places) {
      const gone = now - p.time - LATE, ms = lasts(p.category);
      if (gone >= ms || done.get(key) === p.time) continue;
      done.set(key, p.time);
      if (!p.locator && !hidden(p.category === 'mesh' && p.net ? `mesh:${p.net}` : p.category)) ring(m, key, [p.lat, p.lon], hue(p), ms, Math.max(0, gone));
    }
  }, [run, places]);
  useEffect(() => {
    const m = map.current;
    if (!run || !m) return;
    const over = L.svg({ padding: 0.5 }), g = L.layerGroup().addTo(m), timers = new Set<number>(), p = info.value?.position, ms = lasts('mesh');
    const end = passing.subscribe((v) => {
      if (!v || document.hidden || hidden(`mesh:${v.net}`) || (meshPick.peek() && !v.way.some((s) => s?.[0] === meshPick.peek()!.id))) return;
      const color = NETS[v.net]?.hue ?? HUE.mesh, one = L.layerGroup().addTo(g);
      let last: [number, number] | null = null, gap = false;
      const to = (at: [number, number]) => {
        if (last) for (const o of [{ color, weight: 5, opacity: gap ? 0.3 : 0.75, className: 'passing' }, { color: '#fff', weight: 2, opacity: gap ? 0.45 : 1, className: 'passing runs' }])
          (L.polyline([last, at], { renderer: over, interactive: false, ...o }).addTo(one).getElement() as SVGElement | undefined)?.style.setProperty('--for', `${ms}ms`);
        last = at;
        gap = false;
      };
      for (const s of v.way) if (s) { to([s[1], s[2]]); ring(m, `mesh|${s[0]}`, [s[1], s[2]], color, ms); } else gap = true;
      if (p?.lat != null && p.lon != null) to([p.lat, p.lon]);
      const t = window.setTimeout(() => { timers.delete(t); one.remove(); g.removeLayer(one); }, ms);
      timers.add(t);
    });
    return () => { end(); for (const t of timers) clearTimeout(t); g.remove(); over.remove(); passing.value = null; };
  }, [run]);
}
