// DAB+ radio: choosing a station by name and looking for stations.
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { BLOCKS, blockAt, isDigital } from './bands';
import { ago, freqText } from './format';
import { tr } from './i18n';
import { admin, api, dab, freq, hearDab, info, mode, playing, say, setVolume, stop, volume, type DabService } from './state';

interface Ensemble { freq: number; name: string; services: DabService[]; last: number }
export const store = signal<{ available: boolean; ensembles: Ensemble[] }>({ available: true, ensembles: [] });
export const loadDab = () => api<typeof store.value>('GET', '/dab').then((v) => (store.value = v)).catch(() => {});
/** Progress of a search, 0 to 1. */
const search = signal<{ at: number; found: number } | null>(null);
let run = 0;

const until = async (ok: () => boolean, ms: number, n: number) => {
  for (const end = Date.now() + ms; Date.now() < end && n === run;) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};
async function find() {
  const n = ++run;
  let found = 0;
  for (const [i, b] of BLOCKS.entries()) {
    search.value = { at: i / BLOCKS.length, found };
    hearDab(b.freq, null, true);
    const here = () => dab.value?.freq === b.freq;
    // The decoder reports as soon as it can read the block; names follow a little later.
    if (await until(here, 4500, n) && await until(() => here() && dab.value!.services.length > 0, 4000, n)) {
      await until(() => false, 1500, n);
      found += dab.value?.services.length ?? 0;
    }
    if (n !== run) return;
    if (!playing.value || mode.value !== 'dab' || freq.value !== b.freq) break;
  }
  search.value = null;
  if (playing.value && mode.value === 'dab') stop();
  else setVolume(volume.value);
  await loadDab();
  say(found ? `${found} ${tr('dabFound')}` : tr('dabNothing'));
}
export function cancelSearch() {
  run++;
  search.value = null;
}

/** All known stations in alphabetical order. A station on several blocks appears once, from the block received last. */
export function Stations() {
  useEffect(() => void loadDab(), [dab.value?.services.length]);
  const { available, ensembles } = store.value, s = search.value;
  if (!available) return <p class="muted">{tr('dabMissing')}</p>;
  const one = new Map<number, DabService & { freq: number; last: number }>();
  for (const e of ensembles) for (const x of e.services) if ((one.get(x.sid)?.last ?? 0) < e.last) one.set(x.sid, { ...x, freq: e.freq, last: e.last });
  const list = [...one.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const on = mode.value === 'dab' && playing.value ? dab.value?.playing : null;
  return (
    <div class="stations">
      {list.length > 0 && <div class="chips">{list.map((x) => <button key={x.sid} class="chip" title={`${blockAt(x.freq)?.name ?? ''} · ${ago(x.last)}`} aria-pressed={on === x.sid} disabled={!!s} onClick={() => hearDab(x.freq, x.sid)}>{x.name}</button>)}</div>}
      {!list.length && !s && <p class="muted">{tr('dabNone')}</p>}
      <DabSearch />
    </div>
  );
}
export function DabSearch() {
  const { available, ensembles } = store.value, s = search.value, list = ensembles.flatMap((e) => e.services);
  if (!available) return null;
  return (
    <div>
      {s ? <div class="inline"><progress value={s.at} max={1} aria-label={tr('dabSearch')} /><span>{s.found} {tr('dabFound')}</span><button onClick={() => { cancelSearch(); stop(); void loadDab(); }}>{tr('end')}</button></div>
        : admin.value || info.value?.user?.role === 'listener' ? <button onClick={() => void find()}>{tr(list.length ? 'dabAgain' : 'dabSearch')}</button> : null}
    </div>
  );
}
/** What to say until a digital signal can be read. */
export const waitText = () => (mode.value === 'rade' ? 'radeWait' : mode.value === 'drm' ? 'drmWait' : 'dabWait');
/** The stations of the block that is being received. */
export function Block() {
  const d = dab.value;
  if (!isDigital(mode.value)) return null;
  const other = mode.value !== 'dab', title = mode.value === 'rade' ? 'FreeDV RADE' : 'DRM';
  return (
    <section class="panel">
      <h2>{other ? title : d?.ensemble ?? 'DAB+'} <small class="muted">{blockAt(freq.value)?.name} · {freqText(freq.value)}</small></h2>
      {d?.services.length ? <div class="chips">{d.services.map((x) => <button key={x.sid} class="chip" aria-pressed={d.playing === x.sid} onClick={() => { if (!other) hearDab(freq.value, x.sid); }}>{x.name}</button>)}</div>
        : <p class="muted">{playing.value ? tr(waitText()) : tr('h_audio')}</p>}
      {d?.format && <p class="muted">{d.format}</p>}
    </section>
  );
}
/** Name and text of the station for the dial. */
export const dabName = () => (dab.value ? dab.value.services.find((s) => s.sid === dab.value!.playing)?.name ?? null : null);
