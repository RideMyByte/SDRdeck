// The picture under everything on the map: OpenStreetMap in grey or colour, the stored surroundings or plain outlines.
import { effect, signal } from '@preact/signals';
import L from 'leaflet';
import type { Key } from './i18n';
import { api, info, stored, tiles } from './state';

export type Ground = 'grey' | 'osm' | 'offline' | 'outline';
export const GROUNDS: [Ground, Key][] = [['grey', 'grGrey'], ['osm', 'grColor'], ['offline', 'grOffline'], ['outline', 'grOutline']];
export interface Area { km: number; lat: number; lon: number; detail: number; bytes: number; day: string; time: number }
export interface Offline { area: Area | null; progress: [number, number] | null; error: string | null }
export const ground = stored<Ground>('ground', tiles.value ? 'grey' : 'outline');
export const offline = signal<Offline>({ area: null, progress: null, error: null });
/** What is really shown; without internet it is not what was chosen. */
export const shownGround = signal<Ground | null>(null);
export const loadOffline = () => api<Offline>('GET', '/basemap').then((v) => { offline.value = v; });
// Guests do not get it, because its middle is the place of the station.
effect(() => { const r = info.value?.user?.role; if (r === 'admin' || r === 'listener') void loadOffline().catch(() => {}); });

const OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
/** Square around the station that is there in full. */
export function bounds(a: Area): [[number, number], [number, number]] {
  const y = a.km / 111.2, x = y / Math.cos((a.lat * Math.PI) / 180);
  return [[a.lat - y, a.lon - x], [a.lat + y, a.lon + x]];
}
/** Puts the picture on the map and returns how to take it away. */
export function lay(m: L.Map, want: Ground, area: Area | null): () => void {
  let gone = false, on: L.Layer[] = [];
  const put = (l: L.Layer) => { if (!gone) { l.addTo(m); on.push(l); } }, box = m.getContainer();
  // Grey is always dark, whatever the colours of the page, so that clouds stand out; also when the stored map takes over.
  const show = (g: Ground) => { shownGround.value = g; box.classList.toggle('night', want === 'grey' && g !== 'outline'); };
  const outline = async () => {
    show('outline');
    const [world, topo] = await Promise.all([import('world-atlas/countries-50m.json'), import('topojson-client')]);
    if (gone) return;
    const t = world.default as any, l = L.geoJSON(topo.feature(t, t.objects.countries) as any, { interactive: false, style: { color: '#7f9294', weight: 1, fillColor: '#32444a', fillOpacity: 0.5 }, attribution: 'Natural Earth' });
    put(l);
    l.bringToBack();
  };
  const local = async (a: Area) => {
    show('offline');
    // This package expects Leaflet as a global.
    (window as unknown as { L: typeof L }).L = L;
    const { leafletLayer } = await import('protomaps-leaflet');
    const url = `${location.origin}/api/basemap/map.pmtiles?t=${a.time}`, common = { url, flavor: 'grayscale', lang: document.documentElement.lang || 'en', attribution: `${OSM}, Protomaps` };
    // Europe in outline everywhere, and every street around the station above it.
    put(leafletLayer({ ...common, maxDataZoom: 7, zIndex: 1 }) as unknown as L.Layer);
    put(leafletLayer({ ...common, maxDataZoom: a.detail, minZoom: 9, bounds: bounds(a), zIndex: 2 }) as unknown as L.Layer);
  };
  const instead = () => (area ? local(area) : outline());
  if (want === 'outline') void outline();
  else if (want === 'offline') void instead().catch(() => { if (!gone) void outline(); });
  else {
    show(want);
    const t = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM });
    // Without internet the stored map takes over.
    t.once('tileerror', () => { if (!gone) { t.remove(); void instead().catch(() => { if (!gone) void outline(); }); } });
    put(t);
  }
  return () => { gone = true; for (const l of on) l.remove(); on = []; };
}
