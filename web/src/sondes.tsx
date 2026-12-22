// Weather balloons that were received: where they are, how high they got and whether they still rise.
import { serverNow } from './clock';
import { useEffect, useState } from 'preact/hooks';
import { distanceTo } from './events';
import { focus, mapMinutes } from './focus';
import { ago, freqText, kmText, phase } from './format';
import { lang, tr } from './i18n';
import { api, events, hear } from './state';
import { Icon } from './symbols';

export interface Sonde { id: string; type: string | null; freq: number | null; first: number; last: number; count: number; lat: number; lon: number; alt: number | null; top: number; top_time: number; climb: number | null; speed: number | null; heading: number | null; temp: number | null; humidity: number | null; pressure: number | null; curve: [number, number][] }

function Curve({ s }: { s: Sonde }) {
  if (s.curve.length < 3) return null;
  const W = 300, H = 70, a = s.curve[0][0], b = Math.max(s.last, a + 1), high = Math.max(1000, s.top);
  const x = (t: number) => ((t - a) / (b - a)) * W, y = (v: number) => H - 2 - (Math.max(0, v) / high) * (H - 6);
  return <svg class="flight" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${tr('soCurve')}: ${tr('soTop')} ${metres(s.top)}`}><path d={[...s.curve, [s.last, s.alt ?? 0]].map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('')} /></svg>;
}
const metres = (v: number) => `${Math.round(v).toLocaleString(lang.value)} m`;
const clock = (ms: number) => new Date(ms).toLocaleString(lang.value, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function Sondes() {
  const [list, set] = useState<Sonde[] | null>(null);
  const newest = events.value.find((e) => e.category === 'sonde')?.time ?? 0;
  const load = () => void api<Sonde[]>('GET', '/sondes').then(set).catch(() => set([]));
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load(); }, 60_000); return () => clearInterval(t); }, []);
  // New positions arrive every few seconds; the list follows at a calmer pace.
  useEffect(load, [Math.floor(newest / 15_000)]);
  const now = serverNow();
  return (
    <section class="panel sondes">
      <div class="title"><h2>{tr('c_sonde')}</h2><button class="chip" onClick={() => { hear(404.5e6, 'nfm'); location.hash = '#/listen'; }}>{tr('soSearch')}</button></div>
      <p class="muted">{tr('soHint')}</p>
      {!list ? <p class="muted">{tr('loading')}</p> : !list.length ? <p class="muted">{tr('soNone')}</p> : <ul class="plain">{list.map((s) => {
        const p = phase(s, now), km = distanceTo(s);
        const facts: [string, string | null][] = [
          [tr('altitude'), s.alt != null ? metres(s.alt) : null], [tr('soTop'), `${metres(s.top)}, ${clock(s.top_time)}`], [tr('soClimb'), p !== 'gone' && s.climb != null ? `${s.climb.toLocaleString(lang.value, { maximumFractionDigits: 1 })} m/s` : null],
          [tr('speed'), s.speed != null ? `${Math.round(s.speed * 3.6)} km/h` : null], [tr('distance'), km != null ? kmText(km) : null],
          [tr('soAir'), [s.temp != null && `${s.temp.toLocaleString(lang.value, { maximumFractionDigits: 1 })} °C`, s.humidity != null && `${Math.round(s.humidity)} %`, s.pressure != null && `${Math.round(s.pressure)} hPa`].filter(Boolean).join(', ') || null],
          [tr('soHeard'), `${clock(s.first)} – ${clock(s.last)}`],
        ];
        return <li key={s.id} class={p}>
          <span class="sign"><Icon of="balloon" /></span>
          <div><b>{s.id}</b> <small class="muted">{[s.type, s.freq && freqText(s.freq)].filter(Boolean).join(' · ')}</small>
            <p><b class="phase">{tr(p === 'up' ? 'soUp' : p === 'down' ? 'soDown' : 'soGone')}</b> <small class="muted">{ago(s.last)}</small></p>
            <Curve s={s} />
            <dl>{facts.map(([k, v]) => v && <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            <span class="chips"><button class="chip" onClick={() => { mapMinutes.value = [60, 360, 1440].find((m) => now - s.first < m * 60_000) ?? 1440; focus.value = [s.lat, s.lon]; location.hash = '#/map'; }}>{tr('showMap')}</button>
              {s.freq && p !== 'gone' && <button class="chip" onClick={() => { hear(s.freq!, 'nfm'); location.hash = '#/listen'; }}>▶ {freqText(s.freq)}</button>}</span>
          </div></li>;
      })}</ul>}
    </section>
  );
}
