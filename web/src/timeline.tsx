// The span of time the map shows: two handles over a week of activity.
import { useEffect, useState } from 'preact/hooks';
import { serverNow } from './clock';
import { hueOf } from './events';
import { mapMinutes as minutes, mapUntil as until } from './focus';
import { lang, tr } from './i18n';
import { api } from './state';
import { every } from './poll';

const STEP = 15, WEEK = 10_080, HOUR = 3600e3;
export const SPANS = [15, 60, 360, 1440, 4320, WEEK];
export const spanName = (m: number) => (m < 60 ? `${m} min` : m < 1440 || m % 1440 ? `${(m / 60).toLocaleString(lang.value, { maximumFractionDigits: 1 })} h` : m === WEEK ? tr('oneWeek') : `${m / 1440} ${tr(m === 1440 ? 'dayOne' : 'dayMany')}`);
const when = (t: number) => new Date(t).toLocaleString(lang.value, { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

export function Timeline({ hidden }: { hidden: Set<string> }) {
  const [bars, setBars] = useState<[number, string, number][]>([]), [drag, setDrag] = useState<[number, number] | null>(null);
  useEffect(() => { const load = () => void api<[number, string, number][]>('GET', '/positions/hours').then(setBars).catch(() => {}); load(); const t = every(600_000, load); return () => t(); }, []);
  // Everything in steps back from now; the right end of the scale is now.
  const now = serverNow(), all = WEEK / STEP, back = until.value === null ? 0 : Math.min(all - 1, Math.max(1, Math.round((now - until.value) / 60_000 / STEP)));
  const [a, b] = drag ?? [Math.max(0, all - back - Math.round(minutes.value / STEP)), all - back];
  const time = (s: number) => now - (all - s) * STEP * 60_000;
  const set = (a: number, b: number) => { setDrag(null); minutes.value = Math.max(STEP, (b - a) * STEP); until.value = b >= all ? null : time(b); };
  const begin = Math.floor((now - WEEK * 60_000) / HOUR) * HOUR, hours = WEEK / 60, sum = new Map<number, number>(), top = new Map<number, [string, number]>();
  for (const [t, c, n] of bars) {
    // Aircraft are on the map for an hour only and would cover everything else here.
    if (hidden.has(c) || c === 'aircraft') continue;
    const h = Math.round((t - begin) / HOUR);
    sum.set(h, (sum.get(h) ?? 0) + n);
    if (n > (top.get(h)?.[1] ?? 0)) top.set(h, [c, n]);
  }
  const most = Math.log1p(Math.max(1, ...sum.values())), midnight = Array.from({ length: 8 }, (_, i) => { const d = new Date(begin); d.setHours(24 * i, 0, 0, 0); return +d; }).filter((t) => t > begin && t < now);
  const x = (t: number) => ((t - (now - WEEK * 60_000)) / (WEEK * 60_000)) * 100;
  return (
    <div class="timeline" role="group" aria-label={tr('tlTitle')}>
      <div class="head"><b>{when(time(a))} – {b >= all ? tr('tlNow') : when(time(b))}</b>
        <span class="chips">{SPANS.map((m) => <button key={m} class="chip" aria-pressed={until.value === null && minutes.value === m} onClick={() => { until.value = null; minutes.value = m; }}>{spanName(m)}</button>)}</span></div>
      <div class="track">
        <svg viewBox={`0 0 ${hours} 30`} preserveAspectRatio="none" aria-hidden="true">{[...sum].map(([h, n]) => { const v = (Math.log1p(n) / most) * 30, [c, net] = (top.get(h)?.[0] ?? '').split(':'); return <rect key={h} x={h} y={30 - v} width={0.85} height={v} fill={hueOf(c, net)} />; })}</svg>
        <i class="out" style={{ left: 0, width: `${(a / all) * 100}%` }} /><i class="out" style={{ left: `${(b / all) * 100}%`, right: 0 }} />
        <input type="range" min={0} max={all} value={a} aria-label={tr('tlFrom')} aria-valuetext={when(time(a))} onInput={(e) => { const v = Math.min(Number(e.currentTarget.value), b - 1); e.currentTarget.value = String(v); setDrag([v, b]); }} onChange={(e) => set(Math.min(Number(e.currentTarget.value), b - 1), b)} />
        <input type="range" min={0} max={all} value={b} aria-label={tr('tlTo')} aria-valuetext={b >= all ? tr('tlNow') : when(time(b))} onInput={(e) => { const v = Math.max(Number(e.currentTarget.value), a + 1); e.currentTarget.value = String(v); setDrag([a, v]); }} onChange={(e) => set(a, Math.max(Number(e.currentTarget.value), a + 1))} />
      </div>
      <div class="days" aria-hidden="true">{midnight.map((t) => <span key={t} style={{ left: `${x(t)}%` }}>{new Date(t).toLocaleDateString(lang.value, { weekday: 'short' })}</span>)}</div>
    </div>
  );
}
