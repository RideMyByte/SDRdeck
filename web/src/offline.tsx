// Fetching the map of the surroundings, for the administrator.
import { useEffect, useState } from 'preact/hooks';
import { loadOffline, offline } from './basemap';
import { sizeText } from './format';
import { lang, tr } from './i18n';
import { every } from './poll';
import { api, info, say } from './state';

/** Rough sizes; how much it really is depends on how densely the area is built. */
const SIZES: [number, string][] = [[25, '0.15 GB'], [50, '0.2 GB'], [100, '0.5 GB'], [200, '0.8 GB'], [400, '1 GB']];
export function OfflineMap() {
  const { area, progress, error } = offline.value, [km, set] = useState(0), busy = !!progress;
  useEffect(() => { void loadOffline().catch(() => {}); return busy ? every(2000, () => void loadOffline().catch(() => {})) : undefined; }, [busy]);
  const act = (f: Promise<unknown>) => void f.then(loadOffline).catch((e) => say(e.message)), wanted = km || area?.km || 100;
  const day = area && new Date(`${area.day.slice(0, 4)}-${area.day.slice(4, 6)}-${area.day.slice(6)}T12:00:00Z`).toLocaleDateString(lang.value);
  return (
    <section class="panel">
      <h2>{tr('omTitle')}</h2>
      <p class="muted">{tr('omHint')}</p>
      <p>{area ? `${tr('omHave')}: ${area.km} km, ${sizeText(area.bytes)}, ${tr('omData')} ${day}` : tr('omNone')}</p>
      {error && <p class="bad">{error}</p>}
      {info.value?.position?.lat == null ? <p class="bad">{tr('omPlace')}</p> : progress ? <p role="status">{tr('omBusy')} {progress[1] > 0 && `${sizeText(progress[0])} / ${sizeText(progress[1])}`}<br /><progress max={progress[1] || undefined} value={progress[1] ? progress[0] : undefined} /> <button class="link" onClick={() => act(api('DELETE', '/basemap'))}>{tr('cancel')}</button></p>
        : <div class="chips"><label>{tr('omRadius')} <select value={wanted} onChange={(e) => set(Number(e.currentTarget.value))}>{SIZES.map(([n, s]) => <option key={n} value={n}>{n} km (≈ {lang.value === 'de' ? s.replace('.', ',') : s})</option>)}</select></label>
          <button onClick={() => act(api('POST', '/basemap', { km: wanted }))}>{tr(area ? 'omRenew' : 'omGet')}</button>
          {area && <button class="link" onClick={() => { if (confirm(`${tr('remove')}: ${tr('omTitle')}?`)) act(api('DELETE', '/basemap')); }}>{tr('remove')}</button>}</div>}
    </section>
  );
}
