import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { every } from './poll';
import { lang, tr } from './i18n';
import { type Layer, type SatPass } from './satday';
import { api, info } from './state';

interface Maps { passes: SatPass[]; europe: Partial<Record<Layer, { times: number[] }>> }
export const LAYERS: Layer[] = ['color', 'clouds'];
export const title = (l: Layer) => tr(l === 'color' ? 'satColor' : 'satClouds');
export const maps = signal<Maps | null>(null);
const load = () => api<Maps>('GET', '/satmaps').then((m) => (maps.value = m)).catch(() => {});
export const allowed = () => info.value?.user?.role === 'listener' || info.value?.user?.role === 'admin';
/** New pictures appear while the page is open. */
export const useMaps = () => useEffect(() => { if (!allowed()) return; void load(); return every(300_000, load); }, []);
export const stamp = (ms: number) => new Date(ms).toLocaleString(lang.value, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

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
