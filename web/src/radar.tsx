// Rain on the map. The only weather here that does not come from the antenna, and it says so.
import { signal } from '@preact/signals';
import L from 'leaflet';
import { useEffect, useRef, useState } from 'preact/hooks';
import { serverNow } from './clock';
import { ago, since } from './format';
import { lang, tr } from './i18n';
import { every } from './poll';
import { BOX, measured, rainUrl } from './rain';
import { stamp } from './satmap';
import { stored } from './state';

const rain = stored<{ on: boolean; opacity: number }>('mapRain', { on: false, opacity: 70 });
/** Minutes from now; starts anew with the page. */
const ahead = signal(0);
const failed = signal(false);
/** Colours of the weather service and the millimetres per hour where they begin. */
const SCALE: [string, number][] = [['#33ffff', 0.1], ['#019934', 0.4], ['#99cc01', 2], ['#ffff01', 5], ['#ff8901', 10], ['#fe0000', 30], ['#cc0098', 75]];
const corner = (x: number, y: number) => L.CRS.EPSG3857.unproject(L.point(x, y));

/** Puts the picture on the map. Returns the time it was measured, null if there is none. */
export function useRain(map: { current: L.Map | null }, ready: boolean, until: number | null): number | null {
  const [, tick] = useState(0), shown = useRef<L.ImageOverlay | null>(null), { on, opacity } = rain.value;
  useEffect(() => (on ? every(60_000, () => tick((n) => n + 1)) : undefined), [on]);
  const seen = on ? measured(serverNow(), until) : null, time = seen === null ? null : seen + (until === null ? ahead.value * 60_000 : 0);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    // Above the clouds, below everything that was heard.
    if (!m.getPane('rain')) { const p = m.createPane('rain'); p.style.zIndex = '260'; p.style.pointerEvents = 'none'; }
    m.getPane('rain')!.style.opacity = String(opacity / 100);
  }, [ready, opacity]);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    failed.value = false;
    if (time === null) { shown.current?.remove(); shown.current = null; return; }
    // Moving the slider passes many pictures; only the one where it rests is fetched, and the old one stays until then.
    let next: L.ImageOverlay | null = null;
    const t = setTimeout(() => {
      const o = next = L.imageOverlay(rainUrl(time), L.latLngBounds(corner(BOX[0], BOX[1]), corner(BOX[2], BOX[3])), { pane: 'rain', opacity: 0, alt: tr('raTitle'), attribution: '<a href="https://www.dwd.de/">Deutscher Wetterdienst</a> (CC BY 4.0)' });
      o.on('load', () => { shown.current?.remove(); shown.current = o; next = null; o.setOpacity(1); });
      o.on('error', () => { failed.value = true; o.remove(); shown.current?.remove(); shown.current = null; next = null; });
      o.addTo(m);
    }, shown.current ? 250 : 0);
    return () => { clearTimeout(t); if (map.current) next?.remove(); };
  }, [ready, time]);
  return failed.value ? null : seen;
}

/** One line for the map while the panel is closed. */
export const rainAge = (seen: number, now: number, live: boolean): [string, string] => [tr('raShort'), live && ahead.value ? `${tr('raForecast')} +${ahead.value} min` : since(seen, now)];

export function RainPanel({ seen, live }: { seen: number | null; live: boolean }) {
  const { on, opacity } = rain.value, set = (v: Partial<typeof rain.value>) => (rain.value = { ...rain.value, ...v });
  return (<>
    <h3>{tr('raTitle')}</h3>
    <label class="check"><input type="checkbox" checked={on} onChange={() => set({ on: !on })} />{tr('raShow')}</label>
    {on && <>
      <p class="muted"><small>{seen !== null ? live && ahead.value ? `${tr('raForecast')} ${tr('lyFor')} ${stamp(seen + ahead.value * 60_000)}` : `${tr('raMeasured')} ${stamp(seen)} (${ago(seen)})` : tr(failed.value ? 'raFailed' : 'raOld')}</small></p>
      {live && <label class="slide">{tr('raTime')}<input type="range" min={0} max={105} step={15} value={ahead.value} onInput={(e) => (ahead.value = Number(e.currentTarget.value))} /><output>{ahead.value ? `+${ahead.value} min` : tr('lyNow')}</output></label>}
      <label class="slide">{tr('raStrength')}<input type="range" min={0} max={100} step={5} value={opacity} onInput={(e) => set({ opacity: Number(e.currentTarget.value) })} /><output>{opacity} %</output></label>
      <div class="rainscale" aria-label="mm/h">{SCALE.map(([c, n]) => <span key={n}><i style={{ background: c }} />{n.toLocaleString(lang.value)}</span>)}<span>mm/h</span></div>
      <p class="muted"><small>{tr('raHint')}</small></p>
    </>}
  </>);
}
