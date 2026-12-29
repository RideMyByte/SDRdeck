// The span of time the map shows, over a week of activity: both ends can be dragged, and the whole span by its bar.
import { useEffect, useRef, useState } from 'preact/hooks';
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

type Part = 'from' | 'to' | 'span';
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function Timeline({ hidden }: { hidden: Set<string> }) {
  const [bars, setBars] = useState<[number, string, number][]>([]), [drag, setDrag] = useState<[number, number] | null>(null);
  useEffect(() => { const load = () => void api<[number, string, number][]>('GET', '/positions/hours').then(setBars).catch(() => {}); load(); const t = every(600_000, load); return () => t(); }, []);
  // Everything in steps back from now; the right end of the scale is now.
  const now = serverNow(), all = WEEK / STEP, back = until.value === null ? 0 : Math.min(all - 1, Math.max(1, Math.round((now - until.value) / 60_000 / STEP)));
  const [a, b] = drag ?? [Math.max(0, all - back - Math.round(minutes.value / STEP)), all - back];
  const time = (s: number) => now - (all - s) * STEP * 60_000;
  const set = ([a, b]: [number, number]) => { setDrag(null); minutes.value = Math.max(STEP, (b - a) * STEP); until.value = b >= all ? null : time(b); };
  /** One end or the whole span at another place. An end that meets the other one takes it along. */
  const moved = (what: Part, to: number, [a, b]: [number, number]): [number, number] => {
    if (what === 'from') { const v = clamp(to, 0, all - 1); return [v, Math.max(b, v + 1)]; }
    if (what === 'to') { const v = clamp(to, 1, all); return [Math.min(a, v - 1), v]; }
    const v = clamp(to, 0, all - (b - a)); return [v, v + b - a];
  };
  const track = useRef<HTMLDivElement>(null), held = useRef<{ what: Part; off: number; at: [number, number] } | null>(null);
  const step = (e: PointerEvent) => { const r = track.current!.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * all; };
  const down = (what: Part | null) => (e: PointerEvent) => {
    if (e.button) return;
    e.preventDefault(); e.stopPropagation();
    const s = step(e);
    // Somewhere beside the span: it comes here with its middle.
    const at: [number, number] = what ? [a, b] : moved('span', Math.round(s - (b - a) / 2), [a, b]);
    held.current = { what: what ?? 'span', off: s - (what === 'to' ? at[1] : at[0]), at };
    track.current!.setPointerCapture(e.pointerId);
    setDrag(at);
  };
  const move = (e: PointerEvent) => { const h = held.current; if (h) setDrag((h.at = moved(h.what, Math.round(step(e) - h.off), h.at))); };
  const up = () => { const h = held.current; held.current = null; if (h) set(h.at); };
  const key = (what: Part) => (e: KeyboardEvent) => {
    const by = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -96, PageUp: 96, Home: -all, End: all } as Record<string, number>)[e.key];
    if (!by) return;
    e.preventDefault(); set(moved(what, (what === 'to' ? b : a) + by * (e.shiftKey ? 4 : 1), [a, b]));
  };
  const grip = (what: Part, at: number, name: string, text: string) => <span class={`grip ${what}`} role="slider" tabIndex={0} aria-label={name} aria-valuemin={0} aria-valuemax={all} aria-valuenow={Math.round(at)} aria-valuetext={text} title={name} style={{ left: `${(at / all) * 100}%` }} onPointerDown={down(what)} onKeyDown={key(what)} />;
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
      <div class="head"><b>{when(time(a))} – {b >= all ? tr('tlNow') : new Date(time(a)).toDateString() === new Date(time(b)).toDateString() ? new Date(time(b)).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' }) : when(time(b))}</b>
        <span class="chips"><button class="chip" aria-pressed={until.value === null} onClick={() => (until.value = null)}>{tr('tlNow')}</button>{SPANS.map((m) => <button key={m} class="chip" aria-pressed={minutes.value === m} onClick={() => (minutes.value = m)}>{spanName(m)}</button>)}</span></div>
      <div class="track" ref={track} onPointerDown={down(null)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <svg viewBox={`0 0 ${hours} 30`} preserveAspectRatio="none" aria-hidden="true">{[...sum].map(([h, n]) => { const v = (Math.log1p(n) / most) * 30, [c, net] = (top.get(h)?.[0] ?? '').split(':'); return <rect key={h} x={h} y={30 - v} width={0.85} height={v} fill={hueOf(c, net)} />; })}</svg>
        <i class="out" style={{ left: 0, width: `${(a / all) * 100}%` }} /><i class="out" style={{ left: `${(b / all) * 100}%`, right: 0 }} />
        <i class="in" style={{ left: `${(a / all) * 100}%`, width: `${((b - a) / all) * 100}%` }} onPointerDown={down('span')} />
        {grip('from', a, tr('tlFrom'), when(time(a)))}{grip('to', b, tr('tlTo'), b >= all ? tr('tlNow') : when(time(b)))}{grip('span', (a + b) / 2, tr('tlMove'), `${when(time(a))} – ${b >= all ? tr('tlNow') : when(time(b))}`)}
      </div>
      <div class="days" aria-hidden="true">{midnight.map((t) => <span key={t} style={{ left: `${x(t)}%` }}>{new Date(t).toLocaleDateString(lang.value, { weekday: 'short' })}</span>)}</div>
    </div>
  );
}
