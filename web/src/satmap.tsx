import { signal } from '@preact/signals';
import L from 'leaflet';
import { useEffect, useRef, useState } from 'preact/hooks';
import { every } from './poll';
import { lang, tr } from './i18n';
import { dayOf, type Layer, type SatPass } from './satday';
import { api, info } from './state';

interface Maps { passes: SatPass[]; europe: Partial<Record<Layer, { times: number[] }>> }
const LAYERS: Layer[] = ['color', 'clouds'];
const title = (l: Layer) => tr(l === 'color' ? 'satColor' : 'satClouds');
const maps = signal<Maps | null>(null);
const load = () => api<Maps>('GET', '/satmaps').then((m) => (maps.value = m)).catch(() => {});
const allowed = () => info.value?.user?.role === 'listener' || info.value?.user?.role === 'admin';
/** New pictures appear while the page is open. */
const useMaps = () => useEffect(() => { if (!allowed()) return; void load(); return every(300_000, load); }, []);
const stamp = (ms: number) => new Date(ms).toLocaleString(lang.value, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** What lies on the map; kept while other pages are open. */
const shown = signal<Layer | null>(null);
export function SatLayer({ map, until }: { map: { current: L.Map | null }; until: number | null }) {
  useMaps();
  const on = useRef(new Map<string, L.ImageOverlay>()), passes = maps.value?.passes ?? [], layer = shown.value;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!m.getPane('satellite')) {
      // Above the map images, below everything that was heard.
      const p = m.createPane('satellite');
      p.style.zIndex = '250';
      p.style.pointerEvents = 'none';
    }
    const want = new Map((layer ? dayOf(passes, layer, until) : []).map((p) => [`${p.recording} ${layer} ${p.time}`, p]));
    for (const [k, o] of on.current) if (!want.has(k)) { o.remove(); on.current.delete(k); }
    let z = 1;
    for (const [k, p] of want) {
      let o = on.current.get(k);
      if (!o) { o = L.imageOverlay(`/api/satmaps/${p.recording}/${layer}?t=${p.time}`, p.layers[layer!]!, { pane: 'satellite', opacity: 0.85, alt: `${p.name} ${stamp(p.time)}` }).addTo(m); on.current.set(k, o); }
      o.setZIndex(z++);
    }
  }, [passes, layer, until]);
  if (!allowed() || !passes.length) return null;
  const day = layer ? dayOf(passes, layer, until) : [];
  return (
    <select class="satellite" aria-label={tr('satPictures')} title={day.length ? day.map((p) => `${p.name} ${stamp(p.time)}`).join('\n') : tr('satPictures')} value={layer ?? ''} onChange={(e) => (shown.value = (e.currentTarget.value || null) as Layer | null)}>
      <option value="">{tr('satOff')}</option>
      {LAYERS.filter((l) => passes.some((p) => p.layers[l])).map((l) => <option key={l} value={l}>{`${tr('satPictures')}: ${title(l)}`}</option>)}
    </select>
  );
}

/** The last day put together to one picture with Germany in the middle. */
export function Europe() {
  useMaps();
  const e = maps.value?.europe ?? {}, have = LAYERS.filter((l) => e[l]?.times.length), [chosen, choose] = useState<Layer>('clouds'), l = have.includes(chosen) ? chosen : have[0];
  if (!allowed() || !l) return null;
  const times = e[l]!.times, url = `/api/satmaps/europe/${l}?t=${times.join('-')}`;
  return (
    <section class="panel europe">
      <h2>{tr('satEurope')}</h2>
      <div class="chips groups">{have.map((x) => <button key={x} class="chip" aria-pressed={x === l} onClick={() => choose(x)}>{title(x)}</button>)}</div>
      <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`${tr('satEurope')}: ${title(l)}`} loading="lazy" /></a>
      <p class="muted"><small>{tr('satTimes')}: {[...times].sort((a, b) => b - a).map(stamp).join(' · ')}. {tr(l === 'color' ? 'satColorHint' : 'satCloudsHint')}</small></p>
    </section>
  );
}
