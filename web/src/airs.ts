// Temperatures of the weather stations of amateurs for the map. The hub says which of them are plausible (outdoor.rs).
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { every } from './poll';
import { api, info } from './state';

export interface Air { source: string; lat: number; lon: number; time: number; temp: number; hum?: number; wind?: number; gust?: number; dir?: number; press?: number }
export const airs = signal(new Map<string, Air>());

/** Loads them for now, or as they were at an earlier moment. */
export function useAirs(until: number | null) {
  const who = info.value?.user?.name, at = until === null ? null : Math.round(until / 600e3) * 600e3;
  useEffect(() => {
    if (!who) return;
    let on = true;
    const load = () => void api<Air[]>('GET', `/outdoor/map${at === null ? '' : `?until=${at}`}`).then((v) => { if (on) airs.value = new Map(v.map((a) => [a.source, a])); }).catch(() => {});
    load();
    const t = at === null ? every(300_000, load) : () => {};
    return () => { on = false; t(); };
  }, [at, who]);
}
/** The temperature in a weather report such as "118/002g004t048r000", in °C. */
export function reported(text: string): number | null {
  const m = text.match(/\/[\d.]{3}g[\d. ]{3}t(-\d\d|\d{3})/);
  return m ? (Number(m[1]) - 32) / 1.8 : null;
}
/** What to write at a station: its newest report, if the station is known to be plausible. */
export function warmth(p: { category: string; source: string; time: number; text: string }): number | null {
  const a = p.category === 'aprs' ? airs.value.get(p.source) : undefined;
  if (!a) return null;
  const t = p.time > a.time ? reported(p.text) : null;
  return Math.round(t !== null && Math.abs(t - a.temp) <= 12 ? t : a.temp) + 0;
}
