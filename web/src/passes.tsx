// How well satellites were received: one line per pass, with the signal and the height above the horizon over time.
import { useEffect, useState } from 'preact/hooks';
import { lang, tr } from './i18n';
import { api, planned } from './state';
import { strength, steps } from './format';

export interface Reception { recording: number; satellite: number; name: string; start: number; antenna: string | null; elevation: number; best: number; locked: number; picture: boolean; carrier: boolean; record: string | null; curve: [number, number, number | null, number | null, boolean?][] }
const when = (ms: number) => new Date(ms).toLocaleString(lang.value, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const num = (v: number, digits = 1) => v.toLocaleString(lang.value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const verdict = (r: Reception) => !r.picture && r.locked <= 0 && r.carrier ? tr('passCarrier') : !r.picture && r.locked <= 0 && strength(r.best) === 'none' && r.curve.some((c) => c[4]) ? tr('passGround') : r.picture ? tr(r.record === 'meteor-lrpt' ? 'passPicture' : 'passData') : r.locked > 0 ? `${r.locked} s ${tr('passLocked')}` : tr({ none: 'passNothing', weak: r.record === 'meteor-lrpt' ? 'passWeak' : 'passFaint', good: 'passUnread' }[strength(r.best)] as 'passWeak');

const W = 320, LEFT = 30, RIGHT = 8;
function Line({ r, at, values, low, high, unit, label, height, ticks, marks }: { r: Reception; at: number | null; values: (number | null)[]; low: number; high: number; unit: string; label: string; height: number; ticks: number[]; marks?: boolean[] }) {
  const end = r.curve.at(-1)![0] || 1, first = r.curve[0][0];
  const x = (t: number) => LEFT + ((t - first) / Math.max(1, end - first)) * (W - LEFT - RIGHT), y = (v: number) => 6 + (1 - (Math.max(low, Math.min(high, v)) - low) / (high - low)) * (height - 12);
  const path = r.curve.map((p, i) => (values[i] === null ? '' : `${i && values[i - 1] !== null ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(values[i]!).toFixed(1)}`)).join('');
  return (
    <figure><figcaption>{label}</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label}>
        {ticks.map((t) => <g key={t}><line class="grid" x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} /><text x={LEFT - 4} y={y(t) + 3} text-anchor="end">{t}{unit}</text></g>)}
        <path class="curve" d={path} />
        {marks?.map((m, i) => m && values[i] !== null && <circle key={i} class="ground" cx={x(r.curve[i][0])} cy={y(values[i]!)} r={2.5} />)}
        {at !== null && <><line class="cross" x1={x(r.curve[at][0])} x2={x(r.curve[at][0])} y1={4} y2={height - 4} />{values[at] !== null && <circle cx={x(r.curve[at][0])} cy={y(values[at]!)} r={4} />}</>}
      </svg></figure>
  );
}
export function Curve({ r }: { r: Reception }) {
  const [at, set] = useState<number | null>(null), n = r.curve.length;
  if (n < 2) return null;
  const db = r.curve.map((p) => p[1]), top = db.indexOf(Math.max(...db)), p = r.curve[at ?? top], high = Math.max(10, Math.ceil(Math.max(...db) / 5) * 5);
  const move = (e: PointerEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(), u = ((e.clientX - b.left) / b.width * W - LEFT) / (W - LEFT - RIGHT); set(Math.max(0, Math.min(n - 1, Math.round(u * (n - 1))))); };
  const key = (e: KeyboardEvent) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); set(Math.max(0, Math.min(n - 1, (at ?? top) + d))); } };
  return (
    <div class="passcurve" tabIndex={0} role="group" aria-label={tr('passCurve')} onPointerMove={move} onPointerLeave={() => set(null)} onKeyDown={key} onBlur={() => set(null)}>
      <p aria-live="polite"><b>{num(p[1])} dB</b>{p[4] && <> · {tr('passFromGround')}</>}{p[2] !== null && <> · {p[2]}°</>} <small class="muted">{new Date(r.start + p[0] * 1000).toLocaleTimeString(lang.value)}{at === null && ` · ${tr('passTop')}`}</small></p>
      <Line r={r} at={at} values={db} low={0} high={high} unit="" label={tr('passSignal')} height={90} ticks={steps(high)} marks={r.curve.map((c) => !!c[4])} />
      {r.curve.some((c) => c[4]) && <p class="muted">{tr('passGroundHint')}</p>}
      {r.curve.some((c) => c[2] !== null) && <Line r={r} at={at} values={r.curve.map((c) => c[2])} low={0} high={90} unit="°" label={tr('passHeight')} height={64} ticks={[0, 45, 90]} />}
    </div>
  );
}
export function Passes() {
  const [list, set] = useState<Reception[]>([]), [max, setMax] = useState(8), [open, setOpen] = useState<number | null>(null);
  useEffect(() => void api<Reception[]>('GET', '/receptions').then(set).catch(() => {}), [planned.value]);
  if (!list.length) return null;
  const shown = list.find((r) => r.start === open);
  return (
    <section class="panel passes">
      <h2>{tr('passes')}</h2><p class="muted">{tr('passesHint')}</p>
      <div class="scroll"><table><thead><tr><th>{tr('passBegin')}</th><th>{tr('passSatellite')}</th><th>{tr('passHighest')}</th><th>{tr('antenna')}</th><th>{tr('passBest')}</th><th>{tr('passResult')}</th><th /></tr></thead>
        <tbody>{list.slice(0, max).map((r) => (
          <tr key={r.start}><td>{when(r.start)}</td><td>{r.name}</td><td>{Math.round(r.elevation)}°</td><td>{r.antenna?.replace(/^Antenna /, '') ?? '–'}</td><td>{num(r.best)} dB</td><td>{verdict(r)}</td>
            <td>{r.curve.length > 1 && <button class="link" aria-expanded={open === r.start} onClick={() => setOpen(open === r.start ? null : r.start)}>{tr('passCurve')}</button>}</td></tr>))}</tbody></table></div>
      {shown && <div class="shown"><h3>{shown.name}, {when(shown.start)}</h3><Curve r={shown} /></div>}
      {list.length > max && <button class="more" onClick={() => setMax(max + 20)}>{tr('showMore')} ({list.length - max})</button>}
    </section>
  );
}
