// The weather around the station as wireless sensors measure it: what it is like now, how it went, and why each sensor
// is shown or left out. The hub picks them (outdoor.rs).
import { useEffect, useMemo, useState } from 'preact/hooks';
import { serverNow } from './clock';
import { ago, kmText } from './format';
import { lang, tr, type Key } from './i18n';
import { every } from './poll';
import { api, stored } from './state';

interface Values { time: number; temp?: number; hum?: number; wind?: number; gust?: number; dir?: number; rain?: number; press?: number; light?: number; uv?: number }
interface Sensor { source: string; decoder: string; freq: number; status: 'outside' | 'rare' | 'inside' | 'odd' | 'unsure'; why: string; heard: number; share: number; low_battery: boolean; km: number | null; now: Values; curve: Values[] }
export interface Report { since: number; step: number; stored: boolean; sensors: Sensor[] }
type What = 'temp' | 'hum' | 'wind' | 'rain' | 'press';
const CHARTS: [What, Key, string, number][] = [['temp', 'odTemp', '°C', 1], ['hum', 'odHum', '%', 0], ['wind', 'wxWind', 'km/h', 0], ['rain', 'odRain', 'mm', 1], ['press', 'odPress', 'hPa', 0]];
/** More lines in one picture cannot be told apart. */
const MOST = 5, HOUR = 3600e3;
const hours = stored('outdoorHours', 24);
const SPANS: [number, Key][] = [[24, 'odDay'], [168, 'odWeek'], [720, 'odMonth']];
const num = (v: number, d = 0) => v.toLocaleString(lang.value, { minimumFractionDigits: d, maximumFractionDigits: d });
const middle = (v: number[]) => { const s = [...v].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : null; };
const moment = (t: number) => new Date(t).toLocaleString(lang.value, { weekday: 'short', hour: '2-digit', minute: '2-digit', ...(hours.value > 168 ? { day: 'numeric', month: 'numeric' } : {}) });

/** Round steps for the scale, two to five of them. */
export function scale(low: number, high: number): number[] {
  const room = Math.max(high - low, 1), raw = room / 3, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  const a = Math.floor(low / step), b = Math.max(a + 1, Math.ceil(high / step));
  return Array.from({ length: b - a + 1 }, (_, i) => (a + i) * step);
}
/** Pieces of a line. Where nobody listened there is a gap instead of a guess. */
export function pieces(v: [number, number][], gap: number): [number, number][][] {
  const out: [number, number][][] = [];
  v.forEach((p, i) => { if (i && p[0] - v[i - 1][0] <= gap) out[out.length - 1].push(p); else out.push([p]); });
  return out;
}

function Chart({ what, name, unit, digits, list, from, to, step, at, point }: { what: What; name: string; unit: string; digits: number; list: { s: Sensor; color: string }[]; from: number; to: number; step: number; at: number | null; point: (t: number | null) => void }) {
  const lines = list.map((x) => ({ ...x, v: x.s.curve.flatMap((c): [number, number][] => (c[what] === undefined ? [] : [[c.time, c[what]!]])) })).filter((x) => x.v.length);
  if (!lines.length) return null;
  const all = lines.flatMap((x) => x.v.map((p) => p[1])), zero = what === 'wind' || what === 'rain', ticks = scale(zero ? 0 : Math.min(...all), Math.max(...all)), low = ticks[0], high = ticks[ticks.length - 1];
  const x = (t: number) => ((t - from) / (to - from)) * 600, y = (v: number) => 140 - ((v - low) / (high - low)) * 136;
  const near = (v: [number, number][]) => { if (at === null) return null; const p = v.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a)); return Math.abs(p[0] - at) <= Math.max(step, HOUR / 2) ? p : null; };
  const pick = (e: PointerEvent) => { const r = (e.currentTarget as Element).getBoundingClientRect(); point(from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (to - from)); };
  const said = lines.map((l) => ({ l, p: near(l.v) })).filter((q) => q.p);
  return (
    <figure class="odchart">
      <figcaption><b>{name}</b> <small class="muted">{unit}</small>{at !== null && <span>{moment(at)}{said.length ? '' : ` · ${tr('odSilent')}`}{said.map(({ l, p }) => <span key={l.s.source}><i style={{ background: l.color }} />{num(p![1], digits)}</span>)}</span>}</figcaption>
      <div class="plot">
        {ticks.map((t) => <span key={t} style={{ top: `${(y(t) / 144) * 100}%` }}>{num(t, high - low < 3 && t % 1 ? 1 : 0)}</span>)}
        <svg viewBox="0 0 600 144" preserveAspectRatio="none" role="img" aria-label={`${name}: ${num(Math.min(...all), digits)}–${num(Math.max(...all), digits)} ${unit}`} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => point(null)}>
          {ticks.map((t) => <line key={t} class="grid" x1={0} x2={600} y1={y(t)} y2={y(t)} />)}
          {at !== null && <line class="cross" x1={x(at)} x2={x(at)} y1={0} y2={144} />}
          {lines.map((l) => <path key={l.s.source} style={{ stroke: l.color }} d={pieces(l.v, Math.max(3 * step, HOUR)).map((p) => (p.length === 1 ? `M${x(p[0][0]).toFixed(1)} ${y(p[0][1]).toFixed(1)}h.01` : p.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join(''))).join('')} />)}
          {said.map(({ l, p }) => <path key={`p${l.s.source}`} class="dot" style={{ stroke: l.color }} d={`M${x(p![0]).toFixed(1)} ${y(p![1]).toFixed(1)}h.01`} />)}
        </svg>
      </div>
      <div class="ends"><span>{moment(from)}</span><span>{tr('tlNow')}</span></div>
    </figure>
  );
}

const Tile = ({ name, value, unit, note }: { name: string; value: string; unit: string; note?: string }) => <div><small>{name}</small><b>{value} <i>{unit}</i></b>{note && <small class="muted">{note}</small>}</div>;

export function Outdoor() {
  const [r, set] = useState<Report | null>(null), [at, point] = useState<number | null>(null), h = hours.value;
  useEffect(() => { const load = () => void api<Report>('GET', `/outdoor?hours=${h}`).then(set).catch(() => {}); load(); const t = every(300_000, load); return () => t(); }, [h]);
  const shown = useMemo(() => (r?.sensors ?? []).filter((s) => s.status === 'outside').sort((a, b) => Number(b.why === 'station') - Number(a.why === 'station') || (a.km ?? 0) - (b.km ?? 0) || a.source.localeCompare(b.source)), [r]);
  if (!r || (!r.sensors.length && r.stored)) return null;
  const lines = shown.slice(0, MOST).map((s, i) => ({ s, color: `var(--c${i + 1})` })), to = serverNow();
  // "Now" is what was said within three hours. A sensor nearby counts more than a station in another town.
  const fresh = shown.filter((s) => to - s.now.time < 3 * HOUR), get = (k: keyof Values) => { const v = (l: Sensor[]) => l.flatMap((s) => (s.now[k] === undefined ? [] : [s.now[k]!])), near = v(fresh.filter((s) => s.km === null || s.km < 5)); return middle(near.length ? near : v(fresh)); };
  const temps = shown.filter((s) => s.km === null || s.km < 5).flatMap((s) => s.curve.flatMap((c) => c.temp ?? [])), temp = get('temp'), hum = get('hum'), wind = get('wind'), press = get('press'), uv = get('uv');
  const windy = fresh.find((s) => s.now.wind !== undefined), wet = shown.map((s) => s.curve.filter((c) => c.rain !== undefined).at(-1)?.rain).find((v) => v !== undefined), names: Key[] = ['wN', 'wNE', 'wE', 'wSE', 'wS', 'wSW', 'wW', 'wNW'];
  const newest = fresh.length ? Math.max(...fresh.map((s) => s.now.time)) : null, rest = r.sensors.filter((s) => s.status !== 'outside').sort((a, b) => b.now.time - a.now.time);
  const line = (v: Values) => [v.temp !== undefined && `${num(v.temp, 1)} °C`, v.hum !== undefined && `${num(v.hum)} %`, v.wind !== undefined && `${tr('wxWind')} ${num(v.wind)} km/h`, v.press !== undefined && `${num(v.press)} hPa`].filter(Boolean).join(' · ');
  const row = (s: Sensor, color?: string) => <li key={s.source}><span>{color && <i style={{ background: color }} />}<b>{s.source}</b>{s.km !== null && <small class="muted"> {kmText(s.km)}</small>}</span><span>{line(s.now) || '–'}</span><small class="muted">{tr(`ow_${s.why}` as Key)} · {tr('odHeard')} {num(s.share * 100)} % · {ago(s.now.time)}{s.low_battery && ` · ${tr('snBattery')}`}</small></li>;
  return (
    <section class="panel outdoor">
      <div class="title"><h2>{tr('odTitle')}</h2><div class="chips" role="group" aria-label={tr('situationWindow')}>{SPANS.map(([v, name]) => <button key={v} class="chip" aria-pressed={h === v} onClick={() => (hours.value = v)}>{tr(name)}</button>)}</div></div>
      {!r.stored && <p class="bad">{tr('odNotStored')}</p>}
      {newest !== null ? <><div class="odnow">
        {temp !== null && <Tile name={tr('odTemp')} value={num(temp, 1)} unit="°C" note={temps.length ? `${num(Math.min(...temps), 1)} … ${num(Math.max(...temps), 1)} °C` : undefined} />}
        {hum !== null && <Tile name={tr('odHum')} value={num(hum)} unit="%" />}
        {wind !== null && <Tile name={tr('wxWind')} value={num(wind)} unit="km/h" note={[windy?.now.dir !== undefined && windy.now.wind! > 1 && tr(names[Math.round(windy.now.dir / 45) % 8]), windy?.now.gust !== undefined && `${tr('wxGusts')} ${num(windy.now.gust)}`].filter(Boolean).join(', ')} />}
        {wet !== undefined && <Tile name={tr('odRain')} value={num(wet, 1)} unit="mm" note={tr(SPANS.find((x) => x[0] === h)?.[1] ?? 'odDay')} />}
        {press !== null && <Tile name={tr('odPress')} value={num(press)} unit="hPa" />}
        {uv !== null && uv > 0 && <Tile name="UV" value={num(uv, 1)} unit="" />}
      </div><p class="muted"><small>{tr('odFrom')} {ago(newest)}</small></p></> : r.stored && <p class="muted">{tr(shown.length ? 'odQuiet' : 'odNone')}</p>}
      {lines.length > 0 && <div class="odcharts">{CHARTS.map(([what, name, unit, digits]) => <Chart key={what} {...{ what, unit, digits, at, point }} name={tr(name)} list={lines} from={r.since} to={Math.max(to, r.since + HOUR)} step={r.step} />)}</div>}
      {shown.length > 0 && <><h3>{tr('odChosen')}</h3><ul class="odlist">{shown.map((s, i) => row(s, lines[i]?.color))}</ul></>}
      {rest.length > 0 && <details><summary>{tr('odRest')} <small class="muted">{rest.length}</small></summary>
        {(['rare', 'inside', 'unsure', 'odd'] as const).map((k) => { const v = rest.filter((s) => s.status === k); return v.length > 0 && <div key={k}><h3>{tr(`os_${k}`)}</h3><ul class="odlist">{v.map((s) => row(s))}</ul></div>; })}</details>}
      {lines.length > 0 && <details><summary>{tr('odTable')}</summary><div class="scroll"><table><thead><tr><th>{tr('when')}</th><th>{tr('odSensor')}</th>{CHARTS.map(([w, name, unit]) => <th key={w}>{tr(name)} ({unit})</th>)}</tr></thead>
        <tbody>{lines.flatMap(({ s }) => s.curve.map((c) => ({ s, c }))).sort((a, b) => b.c.time - a.c.time).slice(0, 100).map(({ s, c }) => <tr key={`${s.source}${c.time}`}><td>{moment(c.time)}</td><td>{s.source}</td>{CHARTS.map(([w, , , d]) => <td key={w}>{c[w] === undefined ? '' : num(c[w]!, d)}</td>)}</tr>)}</tbody></table></div></details>}
      <p class="muted"><small>{tr('odHint')}</small></p>
    </section>
  );
}
