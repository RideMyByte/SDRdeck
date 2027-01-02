// The whole spectrum on one logarithmic scale: who uses what, and where the own receivers and antennas are.
import { signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { linkTo, usualMode } from './bands';
import { Info, USE_ENTRY } from './explain';
import { freqRange, parseFreq, waveText, wideFreq } from './format';
import { lang, tr, type Key } from './i18n';
import { every } from './poll';
import { antennaName } from './receiver';
import type { Extra } from './receivers';
import { ALL, around, BLOCKS, freqIn, HIGHEST, LANES, LOWEST, named, place, SHORT, ticks, wave, within, words as typed, zoomed, type Block, type Lane, type Zoom } from './spectrum';
import { admin, api, edge, freq, span } from './state';

interface Row { name: string; from: number; to: number; now?: boolean; note?: string }
interface Segment { from: number; to: number; antenna: string | null }
interface Own { receivers: Row[]; antennas: Row[] }

/** Heights: the scale, a lane with its name (`NAME`) above the blocks, a row of the own station. */
const TOP = 26, LANE = 54, NAME = 15, SMALL = 24;
/** The view stays when the page is left for a moment. */
const zoom = signal<Zoom>(ALL);
/** Where the view is going. Drawn once per picture of the screen, however many movements arrive. */
let target: Zoom = ALL, frame = 0;
const look = (z: Zoom) => { target = z; frame ||= requestAnimationFrame(() => { frame = 0; zoom.value = target; }); };
/** Frequency under the mouse. Only the line and the text below follow it. */
const cursor = signal<number | null>(null);
const chosen = signal<Block | null>(null);
const cut = (b: { from: number; to: number }) => freqRange(Math.max(b.from, LOWEST), Math.min(b.to, HIGHEST));

/** Extra receivers and the antenna of each range; both are settings of the administrator. */
function useOwn(): Own {
  const [more, setMore] = useState<Row[]>([]), [antennas, setAntennas] = useState<Row[]>([]);
  useEffect(() => {
    if (!admin.value) return;
    const load = () => {
      void api<{ running: { id: string; running: boolean; connected: boolean; tuning: { center?: number; rate?: number }; usable: number }[] }>('GET', '/receivers').then(async (s) => {
        const names: Extra[] = s.running.length ? (await api('GET', '/settings')).receivers ?? [] : [];
        setMore(s.running.filter((r) => r.connected && r.running && r.tuning.center).map((r) => { const w = (r.usable || r.tuning.rate || 0) / 2, c = r.tuning.center!; return { name: names.find((n) => n.id === r.id)?.name ?? r.id, from: c - w, to: c + w, now: true }; }));
      }).catch(() => {});
      void Promise.all([api<Segment[]>('GET', '/coverage'), api('GET', '/settings')]).then(([segs, s]) => {
        const rows: Row[] = [];
        for (const g of segs) {
          if (!g.antenna) continue;
          const last = rows[rows.length - 1], label = (s.antennas ?? []).find((a: any) => a.port === g.antenna)?.name;
          const name = antennaName(g.antenna) + (label ? ` · ${label}` : '');
          if (last?.name === name && g.from <= last.to * 1.0001) last.to = g.to; else rows.push({ name, from: g.from, to: g.to });
        }
        setAntennas(rows);
      }).catch(() => {});
    };
    load();
    return every(15_000, load);
  }, [admin.value]);
  const d = edge.value?.device, s = span.value;
  const main: Row[] = d?.running && s.usable ? [{ name: d.info.label, from: s.center - s.usable / 2, to: s.center + s.usable / 2, now: true, note: d.tuning.antenna ? antennaName(d.tuning.antenna) : undefined }] : [];
  return { receivers: [...main, ...more], antennas };
}

/** Text only where it fits; about 6.3 pixels per letter. */
const fits = (s: string, w: number) => s.length * 6.3 + 8 <= w;
const shorten = (s: string, w: number) => (fits(s, w) ? s : w > 46 ? `${s.slice(0, Math.floor((w - 14) / 6.3)).trimEnd()}…` : '');

function Line({ w, height }: { w: number; height: number }) {
  const f = cursor.value, x = f === null ? 0 : place(zoom.value, f) * w;
  return f === null ? null : <line class="cursor" x1={x} x2={x} y1={TOP} y2={height} />;
}
function Readout() {
  const f = cursor.value, z = zoom.value, l = lang.value;
  if (f === null) return <p class="readout">{freqRange(Number(z.from.toPrecision(4)), Number(z.to.toPrecision(4)))}</p>;
  return <p class="readout"><b>{wideFreq(Number(f.toPrecision(5)))}</b> · {waveText(wave(f))} · {within(f).map((b) => b.name[l]).slice(0, 4).join(' · ') || '–'}</p>;
}
/** What is in view, or what was found. Follows when the view has come to rest. */
function List({ hits, open }: { hits: Block[] | null; open: (b: Block) => void }) {
  const [z, set] = useState(zoom.value), l = lang.value, most = 60;
  useEffect(() => { let t = 0; const end = zoom.subscribe((v) => { clearTimeout(t); t = window.setTimeout(() => set(v), 250); }); return () => { end(); clearTimeout(t); }; }, []);
  // The drawing changes with every movement, the list does not.
  return useMemo(() => {
    const listed = hits ?? BLOCKS.filter((b) => b.to > z.from && b.from < z.to);
    if (!listed.length) return <p>{tr('bnNone')}</p>;
    return <><ul class="blocks">{listed.slice(0, most).map((b) => <li key={`${b.lane}${b.from}${b.to}`} class={b.lane}>
      <button class="link" onClick={() => open(b)}><i aria-hidden="true" /><b>{b.name[l]}</b> <span>{cut(b)}</span><small class="muted">{tr(`lane_${b.lane}` as Key)}{b.note ? ` · ${b.note[l]}` : ''}</small></button>
    </li>)}</ul>{listed.length > most && <p class="muted">{listed.length - most} {tr('bnMore')}</p>}</>;
  }, [z, l, hits?.map((b) => b.from).join()]);
}

export function BandsPage() {
  const box = useRef<HTMLDivElement>(null), [w, setW] = useState(0), words = typed.value;
  useEffect(() => () => { typed.value = ''; }, []);
  const own = useOwn(), z = zoom.value, l = lang.value;
  const touch = useRef(new Map<number, number>()), moved = useRef(0);
  useEffect(() => {
    const el = box.current!, r = new ResizeObserver(() => setW(el.clientWidth));
    r.observe(el);
    // Not passive, so that the page does not scroll as well. Sideways moves, the rest zooms.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect(), side = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      look(side ? zoomed(target, 1, 0.5, -e.deltaX / b.width) : zoomed(target, Math.exp(Math.max(-80, Math.min(80, e.deltaY)) * 0.004), (e.clientX - b.left) / b.width));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { r.disconnect(); el.removeEventListener('wheel', wheel); };
  }, []);
  const x = (f: number) => place(z, f) * w;
  const go = (b: { from: number; to: number }, room?: number) => look(around(b.from, b.to, room));
  const open = (b: Block) => { chosen.value = b; };
  const byName = named(words, l), find = /^\s*\d+\s*[cm]?m\s*$/i.test(words) && byName.length ? null : parseFreq(words), hits = words.trim() ? (find !== null ? within(find) : byName) : null;

  const at = (e: PointerEvent) => e.clientX - box.current!.getBoundingClientRect().left;
  const down = (e: PointerEvent) => { touch.current.set(e.pointerId, at(e)); if (touch.current.size === 1) moved.current = 0; };
  const move = (e: PointerEvent) => {
    const p = at(e), old = touch.current.get(e.pointerId);
    cursor.value = freqIn(zoom.value, p / w);
    if (old === undefined) return;
    if (touch.current.size === 1) {
      moved.current += Math.abs(p - old);
      if (moved.current > 5) { box.current!.setPointerCapture(e.pointerId); look(zoomed(target, 1, 0.5, (p - old) / w)); }
    } else {
      const other = [...touch.current].find(([id]) => id !== e.pointerId)![1], before = Math.max(24, Math.abs(old - other)), after = Math.max(24, Math.abs(p - other));
      moved.current += 9;
      look(zoomed(target, before / after, other / w));
    }
    touch.current.set(e.pointerId, p);
  };
  const end = (e: PointerEvent) => { touch.current.delete(e.pointerId); };
  /** A finger is wider than most blocks: take the nearest one of the lane. */
  const tap = (e: MouseEvent) => {
    if (moved.current > 5) return;
    const b = box.current!.getBoundingClientRect(), px = e.clientX - b.left, lane = LANES[Math.floor((e.clientY - b.top - TOP) / LANE)];
    const far = (k: Block) => Math.max(x(k.from) - px, px - x(k.to), 0);
    const near = BLOCKS.filter((k) => k.lane === lane && far(k) < 14).sort((p, q) => far(p) - far(q) || p.to / p.from - q.to / q.from)[0];
    chosen.value = near ?? null;
  };

  const stationTop = TOP + LANES.length * LANE + 26;
  const antennaNames = [...new Set(own.antennas.map((a) => a.name))];
  const height = stationTop + (own.receivers.length + 1 + antennaNames.length) * SMALL + 6;
  const d = edge.value?.device, reach = d && d.info.freq_max > 0 ? { from: Math.max(LOWEST, d.info.freq_min), to: d.info.freq_max } : null;
  const inReach = (f: number) => !!reach && f >= reach.from && f <= reach.to;
  const visible = BLOCKS.filter((b) => b.to > z.from && b.from < z.to);

  /** `next` is where the following bar of the row begins: a name that does not fit into its bar goes beside it. */
  const bar = (r: Row, y: number, cls: string, label: string, next = w, named = true) => {
    const a = Math.max(-2, x(r.from)), b = Math.min(w + 2, x(r.to));
    if (b < 0 || a > w) return null;
    // A receiver sees two of millions of hertz: never thinner than a finger can find.
    const width = Math.max(r.now ? 6 : 3, b - a), left = r.now ? (a + b) / 2 - width / 2 : a, inside = fits(label, width), long = label.length * 6.3 + 8;
    const text = !named ? '' : inside ? label : left + width + long < next ? label : shorten(label, width), beside = text === label && !inside;
    return <g key={`${label}${r.from}`} class={beside ? `${cls} beside` : cls}><title>{`${label}: ${cut(r)}`}</title><rect x={left} y={y + 3} width={width} height={SMALL - 6} rx="3" />{text && <text x={beside ? left + width + 4 : Math.max(4, left + 5)} y={y + 16}>{text}</text>}</g>;
  };

  const seen = (a: Row) => Math.min(w, x(a.to)) - Math.max(0, x(a.from));
  const widest = (rows: Row[]) => rows.reduce((p, q) => (seen(q) > seen(p) ? q : p));
  const piece = (b: Block, y: number, left: number) => b.pieces.map((p, i) => {
    const a = Math.max(left, x(p.from)), c = Math.min(w + 2, x(p.to));
    if (c < 0 || a > w || c - a < 1.5) return null;
    const full = p.name[l], brief = p.use ? SHORT[p.use][l] : full === 'Telekom' || full === 'Vodafone' ? full[0] : full, text = fits(full, c - a) ? full : brief.length * 6.3 + 5 <= c - a ? brief : '';
    return <g key={i} class="piece"><title>{`${b.name[l]}, ${full}: ${cut(p)}`}</title><rect x={a + 0.5} y={y + NAME + 18} width={Math.max(1, c - a - 1.5)} height="17" rx="2" />{text && <text x={Math.max(2, a) + 4} y={y + NAME + 30}>{text}</text>}</g>;
  });
  const lane = (k: Lane, i: number) => {
    const y = TOP + i * LANE, title = tr(`lane_${k}` as Key);
    let taken = 26 + title.length * 7;
    return <g key={k} class={`lane ${k}`}>
      <line x1="0" x2={w} y1={y + LANE - 0.5} y2={y + LANE - 0.5} class="rule" />
      {visible.filter((b) => b.lane === k).map((b) => {
        const a = Math.max(-2, x(b.from)), c = Math.min(w + 2, x(b.to)), width = Math.max(2.5, c - a - 1), split = b.pieces.length > 0 && c - a > 40, name = b.name[l], inside = fits(name, width), long = name.length * 6.3, mid = Math.min(w - long / 2 - 2, (Math.max(0, a) + Math.min(w, c)) / 2);
        // Names of narrow blocks go above them, as many as there is room for.
        const above = !inside && mid - long / 2 > taken;
        if (above) taken = mid + long / 2 + 7;
        const text = inside ? name : above ? '' : shorten(name, width);
        return <g key={`${b.from}${b.to}`} class={chosen.value === b ? 'block on' : 'block'}>
          <title>{`${b.name[l]}: ${cut(b)}`}</title>
          <rect x={a} y={y + NAME} width={width} height={split ? 17 : LANE - NAME - 4} rx="2" />
          {text && <text x={Math.max(2, a) + 4} y={y + NAME + (split ? 12 : 21)}>{text}</text>}
          {above && <text class="above" x={mid} y={y + 12} text-anchor="middle">{name}</text>}
          {split && piece(b, y, a)}
        </g>;
      })}
      <rect class="dot" x="4" y={y + 4} width="8" height="8" rx="2" /><text class="name" x="16" y={y + 12}>{title}</text>
    </g>;
  };

  const c = chosen.value;
  const views: [Key, () => unknown][] = [
    ['bnAll', () => look(ALL)], ['bnRadio', () => go({ from: 1e5, to: 30e6 }, 0.02)], ['bnVhf', () => go({ from: 30e6, to: 1e9 }, 0.02)], ['bnMobile', () => go({ from: 698e6, to: 3.8e9 }, 0.02)], ['bnMicro', () => go({ from: 1e9, to: 1e11 }, 0.02)], ['bnThz', () => go({ from: 1e11, to: 3e12 }, 0.02)],
    ...(span.value.usable ? [['bnHere', () => go({ from: span.value.center - span.value.usable / 2, to: span.value.center + span.value.usable / 2 }, 0.6)] as [Key, () => unknown]] : []),
  ];

  return (
    <div class="bandview">
      <section class="panel">
        <h1>{tr('bands')}</h1>
        <p class="muted">{tr('bnHint')}</p>
        <div class="chips views">{views.map(([k, f]) => <button key={k} class="chip" onClick={() => void f()}>{tr(k)}</button>)}</div>
        <div class="find"><input type="search" value={words} placeholder={tr('bnSearch')} aria-label={tr('bnSearch')} onInput={(e) => (typed.value = e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && hits?.length) { open(hits[0]); go(hits[0], find !== null ? 0.15 : undefined); } }} />
          <button aria-label={tr('bnIn')} title={tr('bnIn')} onClick={() => look(zoomed(target, 0.5))}>+</button><button aria-label={tr('bnOut')} title={tr('bnOut')} onClick={() => look(zoomed(target, 2))}>−</button></div>
        <div class="strip-of" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onPointerLeave={(e) => { end(e); cursor.value = null; }} onClick={tap}>
          <svg width={w} height={height} role="img" aria-label={`${tr('bands')}: ${cut(z)}`}>
            {ticks(z, w).map((f) => { const p = x(f), first = p < 26, last = p > w - 30; return <g key={f} class="tick"><line x1={p} x2={p} y1={TOP - 5} y2={height} /><text x={first ? Math.max(1, p - 10) : p} y="14" text-anchor={first ? 'start' : last ? 'end' : 'middle'}>{f >= 1e9 && f < 1e12 ? `${Number((f / 1e9).toPrecision(9)).toLocaleString(l)} GHz` : wideFreq(f)}</text></g>; })}
            {own.receivers.map((r) => { const a = x(r.from), b = x(r.to); return b > 0 && a < w && <rect key={r.name} class="beam" x={Math.min(a, (a + b) / 2 - 1)} y={TOP} width={Math.max(2, b - a)} height={height - TOP} />; })}
            {LANES.map(lane)}
            <text class="title" x="4" y={stationTop - 8}>{tr('bnStation')}</text>
            {reach && bar({ name: '', ...reach }, stationTop, 'reach', tr('bnReach'))}
            {own.receivers.map((r, i) => bar(r, stationTop + (i + 1) * SMALL, 'sdr', r.name))}
            {antennaNames.map((n, i) => own.antennas.filter((a) => a.name === n).map((a, j, all) => bar(a, stationTop + (own.receivers.length + 1 + i) * SMALL, 'aerial', n, all[j + 1] ? x(all[j + 1].from) : w, a === widest(all))))}
            <Line w={w} height={height} />
          </svg>
        </div>
        <Readout />
      </section>

      {c && <section class={`panel chosen ${c.lane}`} aria-live="polite">
        <div class="head"><h2><i aria-hidden="true" />{c.name[l]}</h2><button class="chip" aria-label={tr('close')} onClick={() => (chosen.value = null)}>×</button></div>
        <p>{cut(c)} · {waveText(wave(c.from))} – {waveText(wave(c.to))} · {tr(`lane_${c.lane}` as Key)}</p>
        {c.note && <p>{c.note[l]}</p>}
        <div class="chips">
          <button class="chip" onClick={() => go(c)}>{tr('bnShow')}</button>
          {c.mode && (inReach(c.from) || inReach(c.to) ? !c.spots.length && <a class="chip" href={linkTo((c.from + c.to) / 2, c.mode)}>▶ {tr('bnListen')}</a> : <span class="muted">{tr('bnOutside')}</span>)}
        </div>
        {own.antennas.length > 0 && inReach(c.from) && <p class="muted">{tr('bnAntennaHere')}: {[...new Set(own.antennas.filter((a) => a.from < c.to && a.to > c.from).map((a) => a.name))].join(', ')}</p>}
        {c.pieces.length > 0 && <><h3>{tr('bnParts')}</h3><table><tbody>{c.pieces.map((p) => <tr key={p.from}><th>{p.name[l]}{p.use && <Info id={USE_ENTRY[p.use]} name={p.name[l]} />}</th><td>{cut(p)}</td></tr>)}</tbody></table></>}
        {c.spots.length > 0 && <><h3>{tr('bnSpots')}</h3><div class="chips">{c.spots.map((s) => (s.mode && inReach(s.freq)
          ? <a key={s.freq} class="chip" href={linkTo(s.freq, s.mode)}>▶ {s.name[l]} <small>{wideFreq(s.freq)}</small></a>
          : <span key={s.freq} class="chip">{s.name[l]} <small>{wideFreq(s.freq)}</small></span>))}</div></>}
      </section>}

      <section class="panel">
        <h2>{tr('bnStation')}</h2>
        <ul class="plain">
          {own.receivers.map((r) => <li key={r.name}><span><b>{r.name}</b> {tr('bnTuned')} {cut(r)}{r.note && ` · ${r.note}`}</span><button class="link" onClick={() => go(r, 0.6)}>{tr('bnShow')}</button></li>)}
          {antennaNames.map((n) => <li key={n}><span><b>{n}</b> {own.antennas.filter((a) => a.name === n).map(cut).join(' · ')}</span></li>)}
        </ul>
        {d && <p class="muted">{freq.value ? <a href={linkTo(freq.value, usualMode(freq.value))}>{wideFreq(freq.value)}</a> : null}</p>}
      </section>

      <section class="panel">
        <h2>{hits ? words : tr('bnView')}</h2>
        <List hits={hits} open={(b) => { open(b); go(b); }} />
        <p class="muted">{tr('bnZero')}</p><p class="muted">{tr('bnSources')}</p>
      </section>
    </div>
  );
}
