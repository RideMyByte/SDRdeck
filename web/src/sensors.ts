// Sensors that do not say where they are belong to the station that hears them: a list in its window on the map.
import { signal } from '@preact/signals';
import L from 'leaflet';
import { useEffect, useMemo } from 'preact/hooks';
import { serverNow } from './clock';
import { ago, brief, freqText, without } from './format';
import { lang, tr } from './i18n';
import { every } from './poll';
import { api, events, info } from './state';

interface Heard { source: string; time: number; freq: number | null; text: string; data: Record<string, any>; count: number }
export const sensors = signal<Heard[]>([]);
/** How long a line stands out after its sensor was heard. */
const FRESH = 10_000;

/** What a sensor measured, in the words of the reader. */
export function readings(d: Record<string, any>): string[] {
  const v: string[] = [], n = (x: unknown): x is number => typeof x === 'number';
  const add = (x: unknown, unit: string, digits = 1, name = '') => { if (n(x)) v.push(`${name && `${name} `}${x.toLocaleString(lang.value, { maximumFractionDigits: digits })}${unit}`); };
  add(d.temperature_C ?? (n(d.temperature_F) ? (d.temperature_F - 32) / 1.8 : null), ' °C');
  add(d.humidity, ' %', 0);
  add(d.moisture, ' %', 0, tr('snMoist'));
  add(d.wind_avg_km_h ?? (n(d.wind_avg_m_s) ? d.wind_avg_m_s * 3.6 : null), ' km/h', 0, tr('snWind'));
  add(d.rain_mm, ' mm', 1, tr('snRain'));
  add(d.pressure_hPa, ' hPa', 0);
  add(n(d.pressure_kPa) ? d.pressure_kPa / 100 : null, ' bar');
  add(d.power_W, ' W', 0);
  if (d.battery_ok === 0) v.push(tr('snBattery'));
  return v;
}

/** Asks for the sensors of a period and keeps them up to date. As places at the station, for the rings around it. */
export function useSensors(minutes: number, until: number | null) {
  useEffect(() => {
    let on = true;
    const load = () => api<Heard[]>('GET', `/sensors?minutes=${minutes}${until === null ? '' : `&until=${Math.round(until)}`}`).then((v) => { if (on) sensors.value = v; }).catch(() => {});
    void load();
    const t = until === null ? every(minutes > 1440 ? 300_000 : 60_000, load) : () => {};
    const end = events.subscribe((v) => {
      const e = v[0];
      if (until !== null || !e || e.category !== 'sensor' || e.lat != null || !e.source || !e.valid) return;
      const list = sensors.peek(), old = list.find((x) => x.source === e.source);
      if (old && old.time >= e.time) return;
      sensors.value = [{ source: e.source, time: e.time, freq: e.freq, text: e.text, data: e.data ?? {}, count: (old?.count ?? 0) + 1 }, ...list.filter((x) => x !== old)];
    });
    return () => { on = false; t(); end(); };
  }, [minutes, until]);
  const p = info.value?.position, lat = p?.lat, lon = p?.lon;
  return useMemo(() => (lat == null || lon == null ? [] : sensors.value.map((s): [string, { category: string; source: string; time: number; lat: number; lon: number }] => [`sensor|${s.source}`, { category: 'sensor', source: s.source, time: s.time, lat, lon }])), [sensors.value, lat, lon]);
}

/** Built from text nodes, because it comes from the air. */
const line = (tag: string, s: string, c = '') => { const e = document.createElement(tag); e.textContent = s; e.className = c; return e; };
/** The window of the station itself. */
export function atHome(d: HTMLElement) {
  const v = sensors.value, now = serverNow(), list = document.createElement('ul');
  list.className = 'sensors';
  for (const s of v) {
    const li = document.createElement('li'), r = readings(s.data ?? {});
    li.style.setProperty('--new', String(Math.max(0, 1 - Math.max(0, now - s.time) / FRESH)));
    li.append(line('b', s.source), line('span', r.length ? r.join(' · ') : brief(without(s.source, s.text), 80)), line('small', [ago(s.time), `${s.count}×`, s.freq && freqText(s.freq)].filter(Boolean).join(' · ')));
    list.append(li);
  }
  d.append(line('strong', info.value?.name ?? ''), line('p', v.length ? `${tr('snTitle')} · ${v.length}` : tr('snNone')));
  if (v.length) d.append(list, line('small', tr('snHint'), 'muted'));
}
/** How many there are, at the sign of the station. */
export function useCount(home: { current: L.Marker | null }, hidden: boolean) {
  const n = hidden ? 0 : sensors.value.length;
  useEffect(() => { const b = home.current?.getElement()?.querySelector('b'); if (b) b.textContent = n ? String(n) : ''; }, [n]);
}
