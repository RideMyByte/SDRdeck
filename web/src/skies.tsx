// The weather as the received reports describe it, all of them together: warnings, situation, coast, sea areas, measurements.
import { serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { days, digest, peak, readable, type Day, type Digest, type Region, type Sea, type Seen } from './digest';
import { ago, freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { Outdoor } from './outdoor';
import { day, hour, num, Seas, span, wind } from './report';
import { api, events, say, type Ev } from './state';
import { seaName } from './weather';

const HOUR = 3600e3, REGIONS: [Region, Key][] = [['north', 'wxNorth'], ['west', 'wxWest'], ['baltic', 'wxBaltic'], ['far', 'wxFar']];
const region = signal<Region>('west');
/** The German weather service renews warnings every three hours and forecasts twice a day. */
const Stamp = ({ time, fresh }: { time: number; fresh: number }) => { const old = serverNow() - time > fresh * HOUR; return <small class={old ? 'bad' : 'muted'}>{tr('wxReceived')} {day(time)} {hour(time)} ({ago(time)}){old && ` – ${tr('wxOld')}`}</small>; };
const top = (s: Seen) => Math.max(s.force?.[1] ?? 0, s.gusts?.[1] ?? 0);
const NAMES: Key[] = ['bf0', 'bf0', 'bf2', 'bf2', 'bf4', 'bf5', 'bf6', 'bf7', 'bf8', 'bf9', 'bf10', 'bf11', 'bf12'];
const Arrow = ({ from }: { from: number | null }) => (from === null ? null : <svg class="arrow" viewBox="-8 -8 16 16" style={{ transform: `rotate(${from + 180}deg)` }} aria-hidden="true"><path d="M0 -7 4.5 5 0 2.2 -4.5 5Z" /></svg>);
const level = (f: number) => (f >= 8 ? 'gale' : f >= 6 ? 'strong' : '');

function Outlook({ name, list }: { name: string; list: Day[] }) {
  const p = peak(list);
  if (!p) return null;
  return (
    <section class="panel outlook"><div class="title"><h2>{name}</h2><Stamp time={Math.max(...list.map((d) => d.top.seen))} fresh={13} /></div>
      <p>{tr('wxPeak')}: <b>{new Date(p.top.time).toLocaleDateString(lang.value, { weekday: 'long' })}, {hour(p.top.time)}</b>, {p.top.wind ? wind(p.top.wind) : ''} {span(p.top.force)} ({tr(NAMES[p.top.force![1]])}){p.top.gusts && `, ${tr('wxGusts')} ${span(p.top.gusts)}`}{p.top.wave !== null && `, ${tr('wxWaves')} ${num(p.top.wave)} m`} – {seaName(p.sea, lang.value)}</p>
      <ol class="days">{list.map((d) => (
        <li key={d.day} class={level(top(d.top))} title={`${seaName(d.sea, lang.value)}, ${hour(d.top.time)}`}>
          <b>{day(d.day)}</b><span class="blow"><Arrow from={d.top.from} />{span(d.top.force)}</span>
          <small>{tr(NAMES[d.top.force![1]])}{d.top.gusts && <><br />{tr('wxGusts')} {span(d.top.gusts)}</>}{d.wave !== null && <><br />{tr('wxWaves')} {num(d.wave)} m</>}</small></li>))}</ol>
    </section>
  );
}

/** Longitude and latitude to the drawing, true to scale in the middle of the Baltic. */
const W = -4, E = 28, S = 52.6, N = 66.2, K = Math.cos((59 * Math.PI) / 180), SIZE = 30;
const xy = (lon: number, lat: number) => [(lon - W) * K * SIZE, (N - lat) * SIZE];
const [WIDE, HIGH] = xy(E, S);
function Chart({ seas }: { seas: Sea[] }) {
  const [land, setLand] = useState(''), list = seas.filter((s) => s.lon > W && s.lon < E && s.lat > S && s.lat < N);
  const times = [...new Set(list.flatMap((s) => s.steps.map((x) => x.time)))].sort((a, b) => a - b), next = Math.max(0, times.findIndex((t) => t >= serverNow() - 6 * HOUR)), [at, setAt] = useState(next), now = times[Math.min(at, times.length - 1)];
  useEffect(() => {
    void Promise.all([import('world-atlas/countries-50m.json'), import('topojson-client')]).then(([w, topo]) => {
      const t = w.default as any, f = (topo.feature(t, t.objects.countries) as any).features;
      let d = '';
      for (const c of f) for (const poly of c.geometry.type === 'Polygon' ? [c.geometry.coordinates] : c.geometry.coordinates) for (const ring of poly) {
        if (!ring.some(([x, y]: number[]) => x > W - 3 && x < E + 3 && y > S - 3 && y < N + 3)) continue;
        // Russia reaches across the date line.
        const across = ring.some(([x]: number[]) => x > 170) && ring.some(([x]: number[]) => x < -170);
        d += ring.map(([x, y]: number[], i: number) => `${i ? 'L' : 'M'}${xy(across && x < 0 ? x + 360 : x, y).map((v) => v.toFixed(1)).join(' ')}`).join('') + 'Z';
      }
      setLand(d);
    }).catch(() => undefined);
  }, []);
  if (!times.length) return null;
  return (
    <section class="panel wxmap"><h2>{tr('wxMap')}</h2>
      <div class="inline"><button aria-label={tr('wxEarlier')} disabled={at <= 0} onClick={() => setAt(at - 1)}>‹</button><input type="range" min={0} max={times.length - 1} value={at} aria-label={tr('wxMap')} aria-valuetext={`${day(now)} ${hour(now)}`} onInput={(e) => setAt(Number(e.currentTarget.value))} /><button aria-label={tr('wxLater')} disabled={at >= times.length - 1} onClick={() => setAt(at + 1)}>›</button><b>{day(now)} {hour(now)}</b></div>
      <svg viewBox={`0 0 ${WIDE.toFixed(0)} ${HIGH.toFixed(0)}`} role="img" aria-label={`${tr('wxMap')}, ${day(now)} ${hour(now)}`}>
        <path class="land" d={land} />
        {list.map((s) => { const p = s.steps.find((x) => x.time === now), [x, y] = xy(s.lon, s.lat); if (!p?.force) return null;
          return <g key={`${s.lat}${s.lon}`} class={`sea ${level(top(p))}`} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}><title>{`${seaName(s, lang.value)}: ${p.wind ? wind(p.wind) : ''} ${span(p.force)}${p.gusts ? `, ${tr('wxGusts')} ${span(p.gusts)}` : ''}${p.wave !== null ? `, ${num(p.wave)} m` : ''}`}</title><circle r="13" />{p.from !== null && <path d="M0 -25 4 -14 -4 -14Z" transform={`rotate(${p.from + 180})`} />}<text dy="4">{p.force[1]}</text></g>; })}
      </svg>
      <p class="muted"><small>{tr('wxMapHint')}</small></p>
    </section>
  );
}

/** WESTNORDWEST takes too much room in a table. */
const short = (s: string) => s.replace(/NORD/g, 'N').replace(/SUED/g, 'S').replace(/WEST/g, 'W').replace(/OST/g, lang.value === 'de' ? 'O' : 'E');
const text = (s: string) => (lang.value === 'de' ? readable(s) : s);
/** What is measured here comes first; it is there even if no report was received. */
export const Skies = () => <><Outdoor /><Reports /></>;
function Reports() {
  const [list, set] = useState<Ev[] | null>(null), newest = events.value.find((e) => e.category === 'weather')?.id;
  useEffect(() => void api<Ev[]>('GET', `/events?category=weather&limit=1500&since=${serverNow() - 4 * 86400e3}`).then(set).catch((e) => { say(e.message); set((l) => l ?? []); }), [newest]);
  const d: Digest | null = useMemo(() => list && digest(list), [list]);
  if (!d) return <p class="muted">{tr('loading')}</p>;
  const ahead = serverNow() - 6 * HOUR, seas = d.seas.map((s) => ({ ...s, steps: s.steps.filter((x) => x.time >= ahead) })).filter((s) => s.steps.length), of = (r: Region) => seas.filter((s) => s.region === r).sort((a, b) => a.lon - b.lon), known = REGIONS.filter(([r]) => of(r).length), shown = known.some(([r]) => r === region.value) ? region.value : known[0]?.[0];
  if (!seas.length && !d.coast && !d.warnings && !d.situation.length && !d.observed.length && !d.notices.length) return <p class="muted">{tr('wxNothing')}</p>;
  return (
    <div class="skies">
      <p class="muted">{tr('wxSource')}</p>
      {d.warnings && <section class={`panel ${d.warnings.list.some((w) => !w.none) ? 'alarm' : ''}`}><div class="title"><h2>{tr('wxWarnings')}</h2><Stamp time={d.warnings.time} fresh={3.5} /></div>
        <ul class="plain">{d.warnings.list.map((w) => <li key={w.place}><b>{tr(({ 'GERMAN BIGHT': 'wxBight', 'WESTERN BALTIC': 'wxWestBaltic', 'SOUTHERN BALTIC': 'wxSouthBaltic' } as Record<string, Key>)[w.place] ?? 'wxArea')}{!/^(GERMAN BIGHT|(WEST|SOUTH)ERN BALTIC)$/.test(w.place) && ` ${w.place}`}</b><span>{w.none ? tr('wxNoWarning') : <span class="bad">{w.text}</span>}</span></li>)}</ul></section>}
      {seas.length > 0 && <><h2>{tr('wxDays')}</h2>
        <div class="outlooks">{known.filter(([r]) => r !== 'far').map(([r, name]) => <Outlook key={r} name={tr(name)} list={days(of(r), ahead)} />)}</div></>}
      <div class="halves">
        {seas.length > 0 && <Chart seas={seas} />}
        <div>
          {d.situation.length > 0 && <section class="panel prose"><h2>{tr('wxSituation')}</h2>{d.situation.map((s) => <div key={s.time}><p>{s.cut && '… '}{text(s.text)}</p><Stamp time={s.time} fresh={13} /></div>)}</section>}
          {d.observed.length > 0 && <section class="panel"><h2>{tr('wxMeasured')}</h2><div class="seas"><table class="observed"><thead><tr><th scope="col">{tr('place')}</th><th scope="col">°C</th><th scope="col">{tr('wxWind')}</th><th scope="col">{tr('wxSky')}</th><th scope="col">hPa</th></tr></thead>
            <tbody>{d.observed.map((o) => <tr key={o.place}><th scope="row">{text(o.place).replace(/(^|[ ./-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())}</th><td>{o.temp ?? '–'}</td><td>{o.force === null ? '–' : `${short(o.wind ?? '')} ${o.force}`}</td><td>{o.sky ? text(o.sky) : '–'}</td><td>{o.pressure ?? '–'}</td></tr>)}</tbody></table></div><Stamp time={Math.max(...d.observed.map((o) => o.time))} fresh={6} /></section>}
        </div>
      </div>
      {d.coast && <section class="panel"><div class="title"><h2>{tr('wxCoast')} {text(d.coast.day).replace(/^./, (c) => c.toUpperCase())}</h2><Stamp time={d.coast.time} fresh={13} /></div>
        <div class="coast">{d.coast.list.map((c, i) => <article key={i}><h3>{c.places.map(text).map((p) => p[0].toUpperCase() + p.slice(1)).join(', ')}</h3>{c.group && <small class="muted">{text(c.group)}</small>}{c.wind && <p><b>{tr('wxWind')}:</b> {text(c.wind)}</p>}{c.sky && <p><b>{tr('wxSky')}:</b> {text(c.sky)}</p>}</article>)}</div></section>}
      {shown && <section class="panel"><h2>{tr('wxOverview')}</h2><div class="chips groups">{known.map(([r, name]) => <button key={r} class="chip" aria-pressed={shown === r} onClick={() => (region.value = r)}>{tr(name)} <small>{of(r).length}</small></button>)}</div><Seas areas={of(shown)} /></section>}
      {d.notices.length > 0 && <section class="panel"><h2>NAVTEX</h2>{d.notices.slice(0, 20).map((n) => <article key={n.time} class="notice"><h3>{n.subject ? (({ 'Navigational warning': tr('nvWarning'), 'Gale warning': tr('nvGale'), 'Weather forecast': tr('nvWeather') } as Record<string, string>)[n.subject] ?? n.subject) : 'NAVTEX'} <small class="muted">{n.station}{n.number}{n.freq != null && ` · ${freqText(n.freq)}`} · {day(n.time)} {hour(n.time)}</small></h3><pre>{n.text}</pre></article>)}</section>}
      <p class="muted"><small>{tr('wxCaution')}</small></p>
    </div>
  );
}
